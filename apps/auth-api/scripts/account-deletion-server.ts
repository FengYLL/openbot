import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { createAccountDeletion } from "../src/server/account-deletion-runtime";
import { AgentMarketplaceError } from "../src/server/agent-marketplace";
import { AgentTemplates } from "../src/server/agent-templates";
import { AuthService, AuthServiceError } from "../src/server/auth-service";
import { D1AuthRepository } from "../src/server/d1-auth-repository";
import { RemoteControlPlane } from "../src/server/remote-control-plane";
import { sqliteD1 } from "./sqlite-d1";

const SOURCE_IP = "127.0.0.1";
const TICKET_KEY_ID = "ticket-1";
const databasePath = process.argv[2];
if (!databasePath) throw new Error("Pass the database path.");
const database = new DatabaseSync(databasePath);
database.exec("PRAGMA foreign_keys = ON");
const d1 = sqliteD1(database);
const repository = new D1AuthRepository(d1);
const service = new AuthService({ repository, delivery: null, exposeDevelopmentCode: true });

const ticketKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const publicJwk = await crypto.subtle.exportKey("jwk", ticketKeys.publicKey);
const privateJwk = await crypto.subtle.exportKey("jwk", ticketKeys.privateKey);
const remote = new RemoteControlPlane(
  {
    DB: d1,
    REMOTE_TICKET_PRIVATE_JWK: JSON.stringify({ ...privateJwk, kid: TICKET_KEY_ID }),
    REMOTE_TICKET_PUBLIC_JWKS: JSON.stringify({ keys: [{ ...publicJwk, kid: TICKET_KEY_ID }] }),
    REMOTE_TICKET_KEY_ID: TICKET_KEY_ID,
  },
  { schedule: () => undefined },
);
const storage = new Miniflare(
  convertV4MiniflareOptions({ modules: true, script: "", r2Buckets: { SKILLS: "account-deletion-skills" } }),
);
const { SKILLS: images } = await storage.getBindings<{ SKILLS: R2Bucket }>();
let imageDeletesLeft = Number.POSITIVE_INFINITY;
const failingImages: R2Bucket = Object.create(images, {
  delete: {
    value: async (keys: string | string[]) => {
      if (imageDeletesLeft <= 0) throw new Error("The image bucket failed.");
      imageDeletesLeft -= 1;
      await images.delete(keys);
    },
  },
});
const templates = new AgentTemplates({ DB: d1, SKILLS: failingImages });
const deletion = createAccountDeletion({
  database: d1,
  hosts: d1,
  repository,
  remote: () => remote,
  avatars: null,
  templates,
  profileChanged: () => Effect.void,
});

interface Answer {
  status: number;
  body?: unknown;
}

function failure(status: number, code: string, message: string): Answer {
  return { status, body: { error: { code, message } } };
}

function recordOf(value: unknown): DynamicRecord {
  return isDynamicRecord(value) ? value : {};
}

function readBody(request: IncomingMessage): Promise<DynamicRecord> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("error", reject);
    request.on("end", () => {
      try {
        resolve(chunks.length ? recordOf(JSON.parse(Buffer.concat(chunks).toString("utf8"))) : {});
      } catch (error) {
        reject(error);
      }
    });
  });
}

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const imageKeys = Effect.fn("AccountDeletionServer.imageKeys")(function* () {
  const listed = yield* Effect.tryPromise(() => images.list());
  return listed.objects.map((object) => object.key);
});

const DELETION_ACTIONS: Partial<Record<string, "status" | "schedule" | "cancel">> = {
  GET: "status",
  POST: "schedule",
  DELETE: "cancel",
};

function route(request: IncomingMessage, body: DynamicRecord) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const token = /^Bearer (\S+)$/u.exec(request.headers.authorization ?? "")?.[1] ?? null;
  const key = `${request.method} ${url.pathname}`;
  return Effect.gen(function* (): Effect.fn.Return<Answer, unknown> {
    if (key === "GET /health/live") return { status: 200, body: { status: "ok" } };
    if (key === "POST /v1/auth/email/start") {
      if (!isString(body.email)) return failure(400, "invalid_email", "Enter a valid email address.");
      return { status: 200, body: yield* service.startEmailSignIn(body.email, SOURCE_IP) };
    }
    if (key === "POST /v1/auth/email/verify") {
      if (!isString(body.challengeId) || !isString(body.code)) {
        return failure(400, "invalid_sign_in_code", "The sign-in code is invalid.");
      }
      return {
        status: 200,
        body: yield* service.verifyEmailCode({
          challengeId: body.challengeId,
          code: body.code,
          sourceIp: SOURCE_IP,
          surface: "desktop",
        }),
      };
    }
    if (key === "POST /test/tick") {
      if (!isNumber(body.now)) return failure(400, "invalid_now", "Pass the time.");
      return { status: 200, body: yield* deletion.tick(body.now) };
    }
    if (key === "GET /test/images") return { status: 200, body: { keys: yield* imageKeys() } };
    if (key === "POST /test/images") {
      const imageKey = body.key;
      if (!isString(imageKey)) return failure(400, "invalid_key", "Pass the image key.");
      yield* Effect.tryPromise(() => images.put(imageKey, "image"));
      return { status: 200, body: {} };
    }
    if (key === "POST /test/image-deletes") {
      imageDeletesLeft = isNumber(body.left) ? body.left : Number.POSITIVE_INFINITY;
      return { status: 200, body: {} };
    }
    const templateId = /^\/v1\/agent-templates\/([^/]+)$/u.exec(url.pathname)?.[1];
    if (templateId && request.method === "GET") return { status: 200, body: yield* templates.get(templateId) };
    if (!token) return failure(401, "unauthorized", "Sign in is required.");
    const user = yield* service.authenticate(token);
    if (!user) return failure(401, "unauthorized", "The session is invalid.");
    if (key === "GET /v1/me") return { status: 200, body: user };
    if (key === "POST /v1/agent-templates") {
      return {
        status: 200,
        body: yield* templates.publish({
          user,
          sourceAgentId: body.sourceAgentId,
          snapshot: body.snapshot,
          avatar: { bytes: pngHeader(1, 1), mimeType: "image/png" },
          card: pngHeader(1200, 630),
        }),
      };
    }
    if (templateId && request.method === "DELETE") {
      yield* templates.unpublish(user.id, templateId);
      return { status: 200, body: { deleted: true } };
    }
    const action = url.pathname === "/v1/me/deletion" ? DELETION_ACTIONS[request.method ?? ""] : undefined;
    if (action) return { status: 200, body: yield* deletion[action](user.id) };
    return failure(404, "not_found", "Not found.");
  }).pipe(
    Effect.catchIf(
      (error) => error instanceof AuthServiceError || error instanceof AgentMarketplaceError,
      (error) => Effect.succeed(failure(error.status, error.code, error.message)),
    ),
  );
}

function send(response: ServerResponse, answer: Answer) {
  response.writeHead(answer.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
}

const server = createServer((request, response) => {
  readBody(request)
    .then((body) => Effect.runPromise(route(request, body)))
    .then(
      (answer) => send(response, answer),
      () => send(response, failure(500, "internal_error", "Internal error.")),
    );
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("The account server has no port.");
  process.stdout.write(`${JSON.stringify({ port: address.port })}\n`);
});
process.on("SIGTERM", () => {
  server.close();
  database.close();
  void storage.dispose().finally(() => process.exit(0));
});
