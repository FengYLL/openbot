import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { McpServerConfig, McpSignInState } from "@openbot/contracts/ipc";
import { OUTLOOK_CALENDAR_MCP_URL } from "@openbot/contracts/outlook-mcp";
import { Effect, Result } from "effect";
import { ImapFlow } from "imapflow";
import { type CalendarServers, calendarApps } from "../src/backend/follow-ups/calendar-apps";
import { createEmailService } from "../src/main/email/email-service";
import { createGitHubRest } from "../src/main/github-rest";

const output = resolve(import.meta.dirname, "../.openbot-build/follow-up-sources-e2e");
mkdirSync(output, { recursive: true });
const checks: string[] = [];
function pass(name: string) {
  checks.push(name);
  process.stdout.write(`PASS ${name}\n`);
}

const mail = { mailboxId: "work", folderPath: "INBOX", uid: 21, messageId: "<question@example.test>" };
const address = "me@example.test";
let sent: "none" | "earlier" | "similar" | "answered" | "unavailable" = "none";
let incoming = true;
let parentId = "<quote@example.test>";
let recipient = "kim@example.test";
let copy: "cc" | "bcc" | undefined;
let lookups = 0;
const original = ImapFlow.prototype.connect;
ImapFlow.prototype.connect = async function () {
  let selected = "";
  Object.assign(this, {
    usable: true,
    logout: async () => {},
    close: () => {},
    list: async () => [
      { path: "INBOX", flags: new Set() },
      { path: "Out", specialUse: "\\Sent", flags: new Set() },
    ],
    getMailboxLock: async (folder: string) => {
      selected = folder;
      Object.assign(this, { mailbox: { path: selected, uidValidity: 1n } });
      return { release: () => {} };
    },
    search: async (query: unknown, options: unknown) => {
      assert.equal(selected, "Out");
      assert.deepEqual(options, { uid: true });
      if (query && typeof query === "object" && "header" in query) {
        assert.deepEqual(query, { header: { "message-id": "<quote@example.test>" } });
        return [7];
      }
      assert.deepEqual(query, {
        or: [{ header: { "in-reply-to": mail.messageId } }, { header: { references: mail.messageId } }],
      });
      lookups++;
      if (sent === "unavailable") throw new Error("Cannot read Sent");
      if (sent === "none") return [];
      return [sent === "earlier" ? 9 : 11];
    },
    fetchAll: async (uids: number[], fields: { flags?: boolean; headers?: string[] }, options: unknown) => {
      assert.deepEqual(options, { uid: true });
      assert.equal(uids.length, 1);
      const uid = uids[0];
      const out = selected === "Out";
      assert.equal(selected, out ? "Out" : "INBOX");
      if (!out && (!incoming || uid !== mail.uid)) return [];
      if (out && uid === 7)
        return [
          {
            uid,
            envelope: {
              messageId: parentId,
              from: [{ address }],
              to: [{ address: recipient, name: "Kim" }],
              ...(copy ? { [copy]: [{ address: "another@example.test" }] } : {}),
              subject: "Quote",
              date: new Date("2027-01-03T10:00:00.000Z"),
            },
          },
        ];
      if (!out && fields.headers)
        return [
          {
            uid,
            envelope: {
              messageId: mail.messageId,
              from: [{ address: "kim@example.test" }],
              inReplyTo: "<quote@example.test>",
            },
            headers: Buffer.from("In-Reply-To: <quote@example.test>\r\n"),
          },
        ];
      if (out && fields.headers) {
        const parent = sent === "similar" ? "<question@example.test.invalid>" : mail.messageId;
        return [{ uid, headers: Buffer.from(`In-Reply-To: ${parent}\r\n`) }];
      }
      const flags = new Set<string>();
      if (fields.flags && Object.keys(fields).length === 2) return [{ uid, flags }];
      const messageId = out ? "<answer@example.test>" : mail.messageId;
      const from = out ? { name: "Me", address } : { name: "Kim", address: "kim@example.test" };
      const date = new Date(Date.UTC(2027, 0, 4, out ? Number(uid) : 10));
      const text = out ? "Here is the quote." : "Can you send a quote?";
      const source = Buffer.from(
        [`From: ${from.name} <${from.address}>`, `Message-ID: ${messageId}`, "Subject: Quote", "", text].join("\r\n"),
      );
      return [{ uid, flags, source, envelope: { messageId, subject: "Quote", from: [from], date } }];
    },
  });
};

function mailbox(enabled: boolean) {
  const directory = mkdtempSync(join(output, "mail-"));
  const account = {
    id: mail.mailboxId,
    address,
    name: "Work",
    hue: 200,
    username: address,
    imap: { host: "imap.example.test", port: 993, security: "tls" },
    smtp: { host: "smtp.example.test", port: 465, security: "tls" },
    providerId: null,
    savesSent: true,
    aliases: [],
    aliasesFound: true,
    catchAll: false,
    secret: Buffer.from("fixture").toString("base64"),
  };
  writeFileSync(join(directory, "email-accounts.json"), JSON.stringify({ version: 1, accounts: [account] }));
  writeFileSync(
    join(directory, "email-preferences.json"),
    JSON.stringify({ version: 1, enabled, defaultAccountId: account.id }),
  );
  return createEmailService({
    directory,
    cipher: { canPersist: () => true, encrypt: (text) => Buffer.from(text), decrypt: (data) => data.toString("utf8") },
    onChanged: () => {},
    onTemplatesChanged: () => {},
    onSyncChanged: () => {},
    generateText: () => Effect.succeed(""),
    drafts: { read: () => Effect.succeed(null), discard: () => Effect.void },
  });
}

const service = mailbox(true);
const disabled = mailbox(false);
try {
  assert.equal(service.followUpMailboxes(), null);
  const pending = await Effect.runPromise(service.checkFollowUp(mail));
  assert.deepEqual(pending, {
    kind: "pending",
    sender: "kim@example.test",
    recipients: [],
    receivedAt: "2027-01-04T10:00:00.000Z",
    truncated: false,
    text: "Kim\nQuote\nCan you send a quote?",
  });
  assert.deepEqual(service.followUpMailboxes(), [{ id: "work", address }]);
  assert.equal(lookups, 1);
  pass("Read the matching message and check the Sent folder by both reply headers");
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail, true)), {
    ...pending,
    recipients: ["kim@example.test"],
    sentName: "Kim",
    sentSubject: "Quote",
  });
  for (const field of ["cc", "bcc"] as const) {
    copy = field;
    assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail, true)), pending);
  }
  copy = undefined;
  pass("A copied recipient prevents a private reply match without exposing the copied address");
  parentId = "<quote@example.test.invalid>";
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail, true)), pending);
  parentId = "<quote@example.test>";
  recipient = "other@example.test";
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail, true)), {
    ...pending,
    recipients: ["other@example.test"],
    sentName: "Kim",
    sentSubject: "Quote",
  });
  pass("Read the exact parent in Sent and keep the original recipient separate from the sender");
  const priorChecks = lookups;
  sent = "earlier";
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail)), pending);
  sent = "similar";
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail)), pending);
  pass("A similar message ID does not count as a reply");
  sent = "answered";
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail)), { kind: "answered" });
  assert.equal(lookups, priorChecks + 3);
  pass("A new reply ends the follow-up. Earlier mail and cached message text do not prevent a fresh check");
  sent = "unavailable";
  assert.ok(Result.isFailure(await Effect.runPromise(Effect.result(service.checkFollowUp(mail)))));
  sent = "none";
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp({ ...mail, messageId: "<different@example.test>" })), {
    kind: "missing",
  });
  incoming = false;
  assert.deepEqual(await Effect.runPromise(service.checkFollowUp(mail)), { kind: "missing" });
  const before = lookups;
  assert.ok(Result.isFailure(await Effect.runPromise(Effect.result(disabled.checkFollowUp(mail)))));
  assert.deepEqual(disabled.followUpMailboxes(), []);
  assert.equal(lookups, before);
  pass("An unavailable Sent folder, a reused UID, message removal and disabled mail block suggestions");
} finally {
  await service.dispose();
  await disabled.dispose();
  ImapFlow.prototype.connect = original;
}

const sha = "a".repeat(40);
const repo = "example/app";
const api = `https://api.github.com/repos/${repo}`;
let state = "open";
let denied = false;
let head = sha;
const suite = { head_sha: sha, status: "completed", conclusion: "failure" };
let checksResponse = { total_count: 1, check_suites: [suite] };
const calls: string[] = [];
const github = createGitHubRest({
  tokens: (repository) => {
    assert.equal(repository, repo);
    return Effect.succeed({ user: "fixture-user", bot: "fixture-app" });
  },
  fetch: async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined);
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fixture-app");
    calls.push(url);
    if (denied) return Response.json({ message: "No access" }, { status: 403 });
    if (url === `${api}/pulls/24`) return Response.json({ state, head: { sha: head } });
    assert.equal(url, `${api}/commits/${sha}/check-suites?per_page=100`);
    return Response.json(checksResponse);
  },
});
const pull = () => Effect.runPromise(github.checkPull(repo, 24));
assert.deepEqual(await pull(), { kind: "failed", sha });
checksResponse = { total_count: 1, check_suites: [{ ...suite, head_sha: "b".repeat(40) }] };
assert.deepEqual(await pull(), { kind: "pending" });
checksResponse = { total_count: 1, check_suites: [{ ...suite, status: "in_progress" }] };
assert.deepEqual(await pull(), { kind: "pending" });
checksResponse = { total_count: 2, check_suites: [{ ...suite, conclusion: "success" }] };
assert.deepEqual(await pull(), { kind: "pending" });
checksResponse.total_count = 1;
assert.deepEqual(await pull(), { kind: "clear" });
pass("Only completed checks on the current commit count. A partial response cannot close a failure");
state = "closed";
assert.deepEqual(await pull(), { kind: "closed" });
assert.equal(calls.length, 11);
denied = true;
await assert.rejects(pull());
denied = false;
head = "../wrong";
await assert.rejects(pull());
await assert.rejects(Effect.runPromise(github.checkPull("example/..", 24)));
await assert.rejects(Effect.runPromise(github.checkPull(repo, 0)));
assert.equal(calls.length, 13);
pass("Closed requests need no checks. Access errors and malformed links do not trigger extra requests");
const calendarConfig = (id: string, url: string): McpServerConfig => ({
  id,
  name: id,
  transport: "http",
  enabled: true,
  command: "",
  args: [],
  env: [],
  envPassthrough: [],
  workingDirectory: "",
  url,
  headers: [],
});
const google = calendarConfig("google", "https://calendarmcp.googleapis.com/mcp/v1");
const outlook = calendarConfig("outlook", OUTLOOK_CALENDAR_MCP_URL);
let signIns: McpSignInState[] = [google, outlook].map(({ id }) => ({ mcpServerId: id, signedIn: true }));
type CalendarReply = Effect.Success<ReturnType<CalendarServers["callTool"]>>;
let reply: CalendarReply = { error: "unset" };
const calendarCalls: { id: string; name: string; args: unknown }[] = [];
const calendars = calendarApps(
  () => ({
    list: () => [google, outlook, calendarConfig("notes", "https://notes.example.test/mcp")],
    signIns: () => signIns,
    callTool: ({ id }, name, args) => {
      calendarCalls.push({ id, name, args });
      return Effect.succeed(reply);
    },
  }),
  (id, agentId) => id === "google" || agentId === "ada",
);
const from = Date.parse("2028-01-03T08:00:00Z");
const readCalendar = (id: string) => Effect.runPromise(calendars.readCalendar(id, from, from + 172_800_000));
const structured = (events: readonly unknown[]) => ({
  result: { content: [], structuredContent: { events } },
});
const guests = [
  { email: address, self: true, responseStatus: "accepted" },
  { displayName: "Kim", email: "kim@example.test" },
  { email: "room@example.test", resource: true },
];
const googleMeeting = {
  id: "google-1",
  summary: "Launch review",
  start: { dateTime: "2028-01-04T13:00:00+01:00", timeZone: "Europe/Warsaw" },
  attendees: guests,
  eventType: "DEFAULT",
  status: "confirmed",
};
const googleEvents = [
  googleMeeting,
  { ...googleMeeting, id: "no-guests", attendees: guests.filter((guest) => guest.self || guest.resource) },
  { ...googleMeeting, id: "alone", attendees: undefined },
  { ...googleMeeting, id: "declined", attendees: [{ self: true, responseStatus: "declined" }, ...guests.slice(1)] },
  { ...googleMeeting, id: "cancelled", status: "cancelled" },
  { ...googleMeeting, id: "private", visibility: "private" },
  { ...googleMeeting, id: "all-day", start: { date: "2028-01-04" } },
  { ...googleMeeting, id: "focus", eventType: "FOCUS_TIME" },
];
assert.equal(calendars.allowsCalendar("outlook", "ada"), true);
assert.equal(calendars.allowsCalendar("outlook", "lee"), false);
assert.deepEqual(calendars.calendars(), [
  { id: "google", name: "google", ready: true },
  { id: "outlook", name: "outlook", ready: true },
]);
const googleExpected = {
  kind: "events",
  events: [{ id: "google-1", title: "Launch review", startAt: "2028-01-04T12:00:00.000Z", people: ["Kim"] }],
};
reply = structured(googleEvents);
assert.deepEqual(await readCalendar("google"), googleExpected);
reply = { result: { content: [{ type: "text", text: JSON.stringify({ events: googleEvents }) }] } };
assert.deepEqual(await readCalendar("google"), googleExpected);
assert.deepEqual(calendarCalls, [
  ...Array.from({ length: 2 }, () => ({
    id: "google",
    name: "list_events",
    args: {
      startTime: "2028-01-03T08:00:00",
      endTime: "2028-01-05T08:00:00",
      timeZone: "UTC",
      pageSize: 50,
      orderBy: "startTime",
    },
  })),
]);
pass(
  "Google Calendar gives only meetings with guests that the user did not decline. Private and all-day events stay out",
);
const outlookMeeting = {
  id: "outlook-1",
  subject: "Quote review",
  start: { dateTime: "2028-01-04T12:00:00.0000000", timeZone: "UTC" },
  isCancelled: false,
  isAllDay: false,
  sensitivity: "normal",
  responseStatus: "organizer",
  organizer: `Me <${address}>`,
  attendees: [
    { type: "required", address: "Kim <kim@example.test>" },
    { type: "resource", address: "Room <room@example.test>" },
  ],
};
reply = structured([
  outlookMeeting,
  {
    ...outlookMeeting,
    id: "outlook-2",
    responseStatus: "accepted",
    organizer: "Lee <lee@example.test>",
    attendees: [{ type: "required", address: `Me <${address}>` }],
  },
  { ...outlookMeeting, id: "no-guests", attendees: [] },
  { ...outlookMeeting, id: "declined", responseStatus: "declined" },
  { ...outlookMeeting, id: "cancelled", isCancelled: true },
  { ...outlookMeeting, id: "all-day", isAllDay: true },
  { ...outlookMeeting, id: "private", sensitivity: "private" },
]);
const outlookStart = "2028-01-04T12:00:00.000Z";
assert.deepEqual(await readCalendar("outlook"), {
  kind: "events",
  events: [
    { id: "outlook-1", title: "Quote review", startAt: outlookStart, people: ["Kim"] },
    { id: "outlook-2", title: "Quote review", startAt: outlookStart, people: ["Lee"] },
  ],
});
assert.deepEqual(calendarCalls.at(-1), {
  id: "outlook",
  name: "list_events",
  args: {
    startDateTime: "2028-01-03T08:00:00.000Z",
    endDateTime: "2028-01-05T08:00:00.000Z",
    timeZone: "UTC",
    top: 50,
  },
});
pass("Outlook Calendar gives only meetings with guests, with the organizer of an invitation and no address");
reply = { result: { content: [], structuredContent: {} } };
assert.deepEqual(await readCalendar("google"), { kind: "events", events: [] });
const failures: CalendarReply[] = [
  { error: "offline" },
  { result: { isError: true, content: [{ type: "text", text: "Backend error" }] } },
  { result: { content: [{ type: "text", text: "not JSON" }] } },
  { result: { content: [], structuredContent: { events: "none" } } },
];
for (const failure of failures) {
  reply = failure;
  await assert.rejects(readCalendar("google"));
}
reply = {
  result: { isError: true, content: [{ type: "text", text: "Access restricted by DLP policy" }] },
};
assert.deepEqual(await readCalendar("google"), { kind: "access" });
const callsBefore = calendarCalls.length;
await assert.rejects(readCalendar("notes"));
signIns = [{ mcpServerId: "google", signedIn: false }];
assert.deepEqual(await readCalendar("google"), { kind: "access" });
assert.deepEqual(await readCalendar("outlook"), { kind: "access" });
assert.equal(
  calendars.calendars()?.some(({ ready }) => ready),
  false,
);
assert.equal(calendarCalls.length, callsBefore);
pass("A failed or malformed calendar reply is a failure, not an empty calendar. A signed-out calendar makes no call");
writeFileSync(
  join(output, "report.json"),
  `${JSON.stringify({ passed: true, checks, sentSearches: lookups, githubReads: calls.length }, null, 2)}\n`,
);
