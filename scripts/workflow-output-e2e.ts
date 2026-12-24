import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { WorkflowGraph, WorkflowNode, WorkflowStep } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { ROUTINE_NO_UPDATE_MARKER } from "../src/backend/agent/routine-quiet-runs";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { MessagingPostFailure } from "../src/backend/messaging/messaging-threads";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { WorkflowGitHubStore } from "../src/backend/workflows/workflow-github-store";
import { WorkflowRunStore } from "../src/backend/workflows/workflow-run-store";
import { WorkflowStore } from "../src/backend/workflows/workflow-store";
import { workflowScheduleDueAt } from "../src/backend/workflows/workflow-triggers";
import { createWorkflows, type WorkflowsHandle } from "../src/backend/workflows/workflows";

const OUT = resolve(import.meta.dirname, "../.openbot-build/workflow-output-e2e");
const CONNECTION = "messaging-e2e";
const PLACE = "C0123";
const WAIT_MS = 5_000;

interface Report {
  checks: string[];
  posts: { connectionId: string; placeId: string; markdown: string; files: string[] }[];
  passed: boolean;
  failure?: string;
}

const report: Report = { checks: [], posts: [], passed: false };
const check = (name: string, ok: boolean, detail?: unknown) => {
  assert.ok(ok, `${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  report.checks.push(name);
};

type PostAnswer = { posted: true; skippedFiles?: readonly string[] } | { failure: MessagingPostFailure };

let answer: "posted" | MessagingPostFailure | "hang" = "posted";
let postStarted = false;
let skipped: string[] = [];
const library = new Set(["picture-file", "late-file"]);
const MANY_FILES = Array.from({ length: INPUT_LIMITS.attachments + 2 }, (_, index) => `file-${index + 1}`);
for (const fileId of MANY_FILES) library.add(fileId);
let agentAnswer = "";
let conditionReply = "no";
let deliveries = 0;

const graphOf = (text: string, output: WorkflowNode["fields"]): WorkflowGraph => ({
  nodes: [
    { id: "prompt", kind: "prompt", at: { x: 0, y: 0 }, fields: { text } },
    { id: "output", kind: "output", at: { x: 300, y: 0 }, fields: { target: "channel", ...output } },
  ],
  edges: [{ id: "edge", from: "prompt", to: "output", type: "text" }],
  strokes: [],
});
const toPlace = { connectionId: CONNECTION, placeId: PLACE };
const pictureGraph = (text: string | null, fileId: string): WorkflowGraph => ({
  nodes: [
    ...(text === null ? [] : [{ id: "prompt", kind: "prompt" as const, at: { x: 0, y: 0 }, fields: { text } }]),
    { id: "picture", kind: "asset", at: { x: 0, y: 200 }, fields: { fileId, file: "old-menu.png" } },
    { id: "output", kind: "output", at: { x: 300, y: 0 }, fields: { target: "channel", ...toPlace } },
  ],
  edges: [
    ...(text === null ? [] : [{ id: "edge", from: "prompt", to: "output", type: "text" as const }]),
    { id: "picture-edge", from: "picture", to: "output", type: "image" },
  ],
  strokes: [],
});

const afterGraph = (source: WorkflowNode, branch?: "yes"): WorkflowGraph => ({
  nodes: [
    { id: "prompt", kind: "prompt", at: { x: -300, y: 0 }, fields: { text: "Look for news." } },
    source,
    { id: "picture", kind: "asset", at: { x: 0, y: 200 }, fields: { fileId: "picture-file" } },
    { id: "output", kind: "output", at: { x: 300, y: 0 }, fields: { target: "channel", ...toPlace } },
  ],
  edges: [
    { id: "ask", from: "prompt", to: source.id, type: "text" },
    { id: "answer", from: source.id, to: "output", type: "text", ...(branch ? { branch } : {}) },
    { id: "picture-edge", from: "picture", to: "output", type: "image" },
  ],
  strokes: [],
});
const manyFilesGraph: WorkflowGraph = {
  nodes: [
    { id: "prompt", kind: "prompt", at: { x: 0, y: 0 }, fields: { text: "All files." } },
    ...MANY_FILES.map((fileId, index) => ({
      id: fileId,
      kind: "asset" as const,
      at: { x: 0, y: 200 * (index + 1) },
      fields: { fileId },
    })),
    { id: "output", kind: "output", at: { x: 300, y: 0 }, fields: { target: "channel", ...toPlace } },
  ],
  edges: [
    { id: "edge", from: "prompt", to: "output", type: "text" },
    ...MANY_FILES.map((fileId) => ({ id: `${fileId}-edge`, from: fileId, to: "output", type: "file" as const })),
  ],
  strokes: [],
};

const directory = await mkdtemp(join(tmpdir(), "openbot-workflow-output-"));
let database = new OpenBotDatabase(directory);
let service: WorkflowsHandle | null = null;

async function open() {
  await Effect.runPromise(database.initialize());
  const workflows = await Effect.runPromise(
    createWorkflows({
      store: new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(() => "UTC") }),
      runs: new WorkflowRunStore({ database }),
      github: new WorkflowGitHubStore({ database }),
      githubApp: () => null,
      delivery: () => ({ status: "completed", turnId: "turn", error: null }),
      turnAnswer: () => agentAnswer,
      sendHandoff: () => Effect.sync(() => `delivery-${++deliveries}`),
      stopDelivery: () => Effect.void,
      generateText: ({ prompt }) =>
        prompt.includes("Is it urgent?")
          ? Effect.succeed(conditionReply)
          : Effect.fail({ message: "The model step fails." }),
      generateMedia: () => Effect.succeed("picture-file"),
      notify: () => {},
      connectionOn: (connectionId) =>
        database.connection
          .prepare("SELECT 1 FROM projection_messaging_connections WHERE connection_id = ? AND enabled = 1")
          .get(connectionId) !== undefined,
      attachmentFile: (attachmentId) =>
        Effect.succeed(
          library.has(attachmentId)
            ? {
                name: attachmentId.startsWith("file-") ? `${attachmentId}.png` : "menu.png",
                path: join(directory, "menu.png"),
                mimeType: "image/png",
              }
            : null,
        ),
      post: (connectionId, placeId, markdown, files) =>
        Effect.suspend(() => {
          postStarted = true;
          report.posts.push({ connectionId, placeId, markdown, files: files.map((file) => file.name) });
          if (answer === "hang") return Effect.never;
          const result: PostAnswer =
            answer !== "posted"
              ? { failure: answer }
              : skipped.length
                ? { posted: true, skippedFiles: skipped }
                : { posted: true };
          return Effect.succeed(result);
        }),
      changed: () => {},
      rearm: () => {},
      timezone: () => "UTC",
    }),
  );
  service = workflows;
  return workflows;
}

async function close() {
  if (service) await Effect.runPromise(service.close());
  service = null;
  database.close();
}

async function outputStep(
  workflows: WorkflowsHandle,
  runId: string,
  until: (step: WorkflowStep) => boolean,
): Promise<WorkflowStep> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const steps = (await runCauseEffect(workflows.run(runId))).steps.filter((step) => step.nodeId === "output");
    const newest = steps.sort((a, b) => b.attempt - a.attempt)[0];
    if (newest && until(newest)) return newest;
    if (Date.now() > deadline) throw new Error(`The output step did not reach the state: ${JSON.stringify(newest)}`);
    await new Promise((done) => setImmediate(done));
  }
}
const ended = (step: WorkflowStep) => step.status !== "running";

async function runEnd(workflows: WorkflowsHandle, runId: string): Promise<string> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const { status } = (await runCauseEffect(workflows.run(runId))).run;
    if (status !== "running" && status !== "stopping") return status;
    if (Date.now() > deadline) throw new Error(`The run did not end: ${status}`);
    await new Promise((done) => setImmediate(done));
  }
}
const deliveryOf = (stepId: string) => new WorkflowRunStore({ database }).output(stepId);

let requests = 0;
async function runOnce(workflows: WorkflowsHandle, workflowId: string, fromNodeId?: string) {
  const start = { workflowId, requestId: `request-${++requests}`, ...(fromNodeId ? { fromNodeId } : {}) };
  return (await runCauseEffect(workflows.startRun(start))).run;
}
async function workflowWith(workflows: WorkflowsHandle, title: string, graph: WorkflowGraph) {
  const created = await runCauseEffect(workflows.create({ title }));
  const saved = await runCauseEffect(
    workflows.saveGraph({ workflowId: created.summary.id, baseRevision: created.revision, graph }),
  );
  assert.ok(saved.ok);
  return created.summary.id;
}

try {
  let workflows = await open();
  const now = new Date().toISOString();
  database.connection
    .prepare(
      `INSERT INTO projection_messaging_connections
         (connection_id, platform, workspace_id, workspace_name, enabled, created_at, updated_at)
       VALUES (?, 'slack', 'T0123', 'Acme', 1, ?, ?)`,
    )
    .run(CONNECTION, now, now);

  const noPlace = await workflowWith(workflows, "No place", graphOf("Hello", { connectionId: CONNECTION }));
  const noPlaceRun = await runOnce(workflows, noPlace);
  let step = await outputStep(workflows, noPlaceRun.id, ended);
  check(
    "an output with no place fails and posts nothing",
    step.status === "failed" &&
      step.error === sourceText("error.workflow.outputPlaceMissing") &&
      report.posts.length === 0,
    step,
  );
  const noPlaceDetail = await runCauseEffect(workflows.get(noPlace));
  await runCauseEffect(
    workflows.saveGraph({
      workflowId: noPlace,
      baseRevision: noPlaceDetail.revision,
      graph: graphOf("Hello", toPlace),
    }),
  );
  await runCauseEffect(workflows.retryStep({ stepId: step.id, requestId: `request-${++requests}` }));
  step = await outputStep(workflows, noPlaceRun.id, (candidate) => candidate.attempt === 2 && ended(candidate));
  check(
    "a retry uses the place chosen after the failure",
    step.status === "done" && report.posts.at(-1)?.placeId === PLACE && report.posts.length === 1,
    step,
  );

  const digest = await workflowWith(workflows, "Daily digest", graphOf("Three new competitors.", toPlace));
  let run = await runOnce(workflows, digest);
  step = await outputStep(workflows, run.id, ended);
  check(
    "a post ends the step as done with its input",
    step.status === "done" && step.output === "Three new competitors.",
    step,
  );
  check(
    "the place gets the workflow's name over the text",
    report.posts.at(-1)?.markdown === "**Daily digest**\n\nThree new competitors." &&
      report.posts.at(-1)?.connectionId === CONNECTION &&
      report.posts.at(-1)?.placeId === PLACE,
    report.posts.at(-1),
  );
  check("the post is kept as sent", deliveryOf(step.id)?.status === "sent");
  check("the run ends as done", (await runEnd(workflows, run.id)) === "done");

  const quiet = await workflowWith(workflows, "Quiet", graphOf("   ", toPlace));
  const postsBefore = report.posts.length;
  step = await outputStep(workflows, (await runOnce(workflows, quiet)).id, ended);
  check("empty text posts nothing", step.status === "done" && report.posts.length === postsBefore, step);

  for (const [failure, key, kept] of [
    ["not-running", "error.workflow.outputNotRunning", "failed"],
    ["refused", "error.workflow.outputRefused", "failed"],
    ["gone", "error.workflow.outputConnectionOff", "failed"],
    ["unknown", "error.workflow.outputUncertain", "uncertain"],
  ] as const) {
    answer = failure;
    step = await outputStep(workflows, (await runOnce(workflows, digest)).id, ended);
    const row = deliveryOf(step.id);
    check(
      `a ${failure} post fails the step with its sentence`,
      step.status === "failed" && step.error === sourceText(key) && row?.status === kept && row?.reason === failure,
      { step, row },
    );
  }

  answer = "posted";
  const pictured = await workflowWith(workflows, "Lunch", pictureGraph("New menu.", "picture-file"));
  step = await outputStep(workflows, (await runOnce(workflows, pictured)).id, ended);
  check(
    "a picture input goes to the place with the text",
    step.status === "done" &&
      step.output === "New menu." &&
      report.posts.at(-1)?.markdown === "**Lunch**\n\nNew menu." &&
      report.posts.at(-1)?.files.join() === "menu.png",
    { step, post: report.posts.at(-1) },
  );
  const pictureDone = step;

  skipped = ["menu.png"];
  step = await outputStep(workflows, (await runOnce(workflows, pictured)).id, ended);
  const skippedNote = sourceText("status.messaging.filesSkipped", { names: "menu.png" });
  check(
    "a picture that the place did not take keeps the step done with a note",
    step.status === "done" &&
      step.output === `New menu.\n\n${skippedNote}` &&
      deliveryOf(step.id)?.status === "sent" &&
      deliveryOf(step.id)?.reason === "menu.png",
    { step, row: deliveryOf(step.id) },
  );
  skipped = [];

  const pictureOnly = await workflowWith(workflows, "Picture only", pictureGraph(null, "picture-file"));
  step = await outputStep(workflows, (await runOnce(workflows, pictureOnly)).id, ended);
  check(
    "a picture with no text is sent alone",
    step.status === "done" && report.posts.at(-1)?.markdown === "" && report.posts.at(-1)?.files.join() === "menu.png",
    { step, post: report.posts.at(-1) },
  );

  const late = await workflowWith(workflows, "Late picture", pictureGraph(null, "late-file"));
  const latePicture = await outputStep(workflows, (await runOnce(workflows, late)).id, ended);
  check("a second picture with no text is sent alone", latePicture.status === "done", latePicture);

  const lost = await workflowWith(workflows, "Lost picture", pictureGraph("New menu.", "deleted-file"));
  step = await outputStep(workflows, (await runOnce(workflows, lost)).id, ended);
  check(
    "a picture that is not in the library leaves the text sent and names the picture in the note",
    step.status === "done" &&
      step.output === `New menu.\n\n${sourceText("status.messaging.filesSkipped", { names: "old-menu.png" })}` &&
      report.posts.at(-1)?.markdown === "**Lost picture**\n\nNew menu." &&
      report.posts.at(-1)?.files.length === 0,
    { step, post: report.posts.at(-1) },
  );

  const lostOnly = await workflowWith(workflows, "Lost picture only", pictureGraph(null, "deleted-file"));
  const postsLost = report.posts.length;
  step = await outputStep(workflows, (await runOnce(workflows, lostOnly)).id, ended);
  check(
    "a lost picture with no text fails the step and posts nothing",
    step.status === "failed" &&
      step.error === sourceText("error.workflow.mediaInputMissing") &&
      report.posts.length === postsLost,
    step,
  );

  const news = afterGraph({
    id: "agent",
    kind: "agent",
    at: { x: 0, y: 0 },
    fields: { agentId: "agent-news", task: "Report the news." },
  });
  const agentNews = await workflowWith(workflows, "News", news);
  agentAnswer = "Two new items.";
  let newsRun = await runOnce(workflows, agentNews);
  await runCauseEffect(workflows.sweep());
  step = await outputStep(workflows, newsRun.id, ended);
  check(
    "an agent's answer goes to the place with the picture",
    step.status === "done" &&
      report.posts.at(-1)?.markdown === "**News**\n\nTwo new items." &&
      report.posts.at(-1)?.files.join() === "menu.png",
    { step, post: report.posts.at(-1) },
  );

  agentAnswer = ROUTINE_NO_UPDATE_MARKER;
  let postsQuiet = report.posts.length;
  newsRun = await runOnce(workflows, agentNews);
  await runCauseEffect(workflows.sweep());
  step = await outputStep(workflows, newsRun.id, ended);
  check(
    "an agent with nothing to report posts no picture",
    step.status === "done" && step.output === "" && report.posts.length === postsQuiet,
    { step, posts: report.posts.slice(postsQuiet) },
  );

  const checked = afterGraph(
    {
      id: "condition",
      kind: "condition",
      at: { x: 0, y: 0 },
      fields: { rule: "Is it urgent?" },
    },
    "yes",
  );
  const model = afterGraph({ id: "llm", kind: "llm", at: { x: 0, y: 0 }, fields: { prompt: "Write the post." } });
  for (const [title, graph, status] of [
    ["Condition", checked, "skipped"],
    ["Failed text", model, "done"],
  ] as const) {
    postsQuiet = report.posts.length;
    step = await outputStep(
      workflows,
      (await runOnce(workflows, await workflowWith(workflows, title, graph))).id,
      ended,
    );
    check(
      `${title}: a picture does not go out when its text step gave no text`,
      step.status === status && report.posts.length === postsQuiet,
      { step, posts: report.posts.slice(postsQuiet) },
    );
  }

  const at = { x: 0, y: 0 };
  const prompt: WorkflowNode = { id: "prompt", kind: "prompt", at, fields: { text: " " } };
  const gate: WorkflowNode = { id: "gate", kind: "condition", at, fields: { rule: "Is it urgent?" } };
  const approval: WorkflowNode = { id: "approval", kind: "approval", at, fields: { question: "Post it?" } };
  const quietAgent: WorkflowNode = { id: "agent", kind: "agent", at, fields: { agentId: "agent-news", task: "News." } };
  const failing: WorkflowNode = { id: "llm", kind: "llm", at, fields: { prompt: "Write the post." } };
  const text = (from: string, to: string, branch?: "yes" | "no") => ({
    id: `${from}-${to}`,
    from,
    to,
    type: "text" as const,
    ...(branch ? { branch } : {}),
  });
  const withPicture = (nodes: WorkflowNode[], edges: WorkflowGraph["edges"]): WorkflowGraph => ({
    nodes: [
      ...nodes,
      { id: "picture", kind: "asset", at, fields: { fileId: "picture-file" } },
      { id: "output", kind: "output", at, fields: { target: "channel", ...toPlace } },
    ],
    edges: [...edges, { id: "picture-edge", from: "picture", to: "output", type: "image" }],
    strokes: [],
  });
  const withGeneratedPicture = (nodes: WorkflowNode[], edges: WorkflowGraph["edges"]): WorkflowGraph => {
    const graph = withPicture(nodes, edges);
    const picture: WorkflowNode = { id: "picture", kind: "image", at, fields: { prompt: "A menu." } };
    return { ...graph, nodes: graph.nodes.map((node) => (node.id === picture.id ? picture : node)) };
  };
  const style: WorkflowNode = { id: "style", kind: "prompt", at, fields: { text: "Short and friendly." } };
  const promptedBranch = withGeneratedPicture(
    [prompt, gate, style, failing],
    [text("prompt", "gate"), text("gate", "llm", "yes"), text("style", "llm"), text("llm", "output")],
  );
  const eitherBranch = withPicture(
    [prompt, gate, approval],
    [text("prompt", "gate"), text("gate", "approval", "yes"), text("approval", "output"), text("gate", "output", "no")],
  );
  const trigger = (id: string): WorkflowNode => ({ id, kind: "trigger", at, fields: { trigger: "manual" } });
  const cases: { title: string; graph: WorkflowGraph; reply: "yes" | "no"; sends: boolean; from?: string }[] = [
    {
      title: "Failed text behind an approval",
      graph: withPicture(
        [prompt, failing, approval],
        [text("prompt", "llm"), text("llm", "approval"), text("approval", "output"), text("prompt", "output")],
      ),
      reply: "yes",
      sends: false,
    },
    {
      title: "Text step on a closed branch",
      graph: withPicture(
        [prompt, gate, failing],
        [text("prompt", "gate"), text("gate", "llm", "yes"), text("llm", "output")],
      ),
      reply: "no",
      sends: false,
    },
    { title: "Prompted text step on a closed branch", graph: promptedBranch, reply: "no", sends: false },
    {
      title: "Generated picture after a passed check",
      graph: withGeneratedPicture([prompt, gate], [text("prompt", "gate"), text("gate", "output", "yes")]),
      reply: "yes",
      sends: true,
    },
    {
      title: "Check passed before its loop ran",
      graph: withPicture(
        [prompt, gate, failing],
        [text("prompt", "gate"), text("gate", "output", "yes"), text("gate", "llm", "no"), text("llm", "gate")],
      ),
      reply: "yes",
      sends: true,
    },
    {
      title: "Text of another trigger",
      graph: withPicture(
        [trigger("first"), trigger("second"), prompt, approval],
        [text("first", "approval"), text("approval", "output"), text("second", "output")],
      ),
      reply: "yes",
      sends: true,
      from: "first",
    },
    {
      title: "Agent of another trigger",
      graph: withPicture(
        [trigger("first"), trigger("second"), quietAgent],
        [text("first", "output"), text("second", "agent"), text("agent", "output")],
      ),
      reply: "yes",
      sends: true,
      from: "first",
    },
    {
      title: "Passed check",
      graph: withPicture([prompt, gate], [text("prompt", "gate"), text("gate", "output", "yes")]),
      reply: "yes",
      sends: true,
    },
    {
      title: "Approved picture",
      graph: withPicture([prompt, approval], [text("prompt", "approval"), text("approval", "output")]),
      reply: "yes",
      sends: true,
    },
    { title: "Approved branch", graph: eitherBranch, reply: "yes", sends: true },
    { title: "Other branch", graph: eitherBranch, reply: "no", sends: true },
    {
      title: "Quiet agent behind a check",
      graph: withPicture(
        [prompt, quietAgent, gate],
        [text("prompt", "agent"), text("agent", "gate"), text("gate", "output", "yes")],
      ),
      reply: "yes",
      sends: false,
    },
    {
      title: "Failed text next to a blank prompt",
      graph: withPicture([prompt, failing], [text("prompt", "llm"), text("llm", "output"), text("prompt", "output")]),
      reply: "yes",
      sends: false,
    },
  ];
  for (const { title, graph, reply, sends, from } of cases) {
    conditionReply = reply;
    const before = report.posts.length;
    const started = await runOnce(workflows, await workflowWith(workflows, title, graph), from);
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      await runCauseEffect(workflows.sweep());
      const { steps, run: state } = await runCauseEffect(workflows.run(started.id));
      const waiting = steps.find((candidate) => candidate.status === "approval");
      if (waiting) await runCauseEffect(workflows.decide({ stepId: waiting.id, approved: true }));
      if (state.status !== "running" && state.status !== "approval") break;
      assert.ok(Date.now() < deadline, `${title}: the run did not end.`);
      await new Promise((done) => setImmediate(done));
    }
    const posts = report.posts.slice(before);
    check(
      `${title}: the picture ${sends ? "goes alone" : "stays unsent"} with no text`,
      sends ? posts.length === 1 && posts[0]?.markdown === "" && posts[0].files.join() === "menu.png" : !posts.length,
      { posts },
    );
  }

  const blank = await workflowWith(workflows, "Blank prompt", pictureGraph("  ", "picture-file"));
  step = await outputStep(workflows, (await runOnce(workflows, blank)).id, ended);
  check(
    "a picture next to a blank prompt is sent alone",
    step.status === "done" && report.posts.at(-1)?.markdown === "" && report.posts.at(-1)?.files.join() === "menu.png",
    { step, post: report.posts.at(-1) },
  );

  const many = await workflowWith(workflows, "Many files", manyFilesGraph);
  step = await outputStep(workflows, (await runOnce(workflows, many)).id, ended);
  check(
    "more files than one post can hold leave the text sent and name the rest",
    step.status === "done" &&
      step.output ===
        `All files.\n\n${sourceText("status.messaging.filesSkipped", { names: "file-11.png, file-12.png" })}` &&
      report.posts.at(-1)?.markdown === "**Many files**\n\nAll files." &&
      report.posts.at(-1)?.files.length === INPUT_LIMITS.attachments,
    { step, post: report.posts.at(-1) },
  );

  answer = "not-running";
  run = await runOnce(workflows, digest);
  const failed = await outputStep(workflows, run.id, ended);
  answer = "posted";
  await runCauseEffect(workflows.retryStep({ stepId: failed.id, requestId: `request-${++requests}` }));
  step = await outputStep(workflows, run.id, (candidate) => candidate.attempt === 2 && ended(candidate));
  check(
    "a retry posts the same text again",
    step.status === "done" && report.posts.at(-1)?.markdown === "**Daily digest**\n\nThree new competitors.",
    step,
  );
  check("the run of a retried post ends as done", (await runEnd(workflows, run.id)) === "done");

  database.connection.prepare("UPDATE projection_messaging_connections SET enabled = 0").run();
  const postsOff = report.posts.length;
  step = await outputStep(workflows, (await runOnce(workflows, digest)).id, ended);
  check(
    "an off connection fails the step and posts nothing",
    step.status === "failed" &&
      step.error === sourceText("error.workflow.outputConnectionOff") &&
      report.posts.length === postsOff,
    step,
  );
  database.connection.prepare("UPDATE projection_messaging_connections SET enabled = 1").run();

  answer = "hang";
  postStarted = false;
  run = await runOnce(workflows, digest);
  step = await outputStep(workflows, run.id, () => postStarted);
  check("a post on its way keeps the step running", step.status === "running" && workflows.working());
  await runCauseEffect(workflows.stopStep(step.id));
  step = await outputStep(workflows, run.id, ended);
  check(
    "a stop during a post stops the step and keeps the post as uncertain",
    step.status === "stopped" && deliveryOf(step.id)?.status === "uncertain",
    { step, row: deliveryOf(step.id) },
  );
  check("nothing works after the stop", !workflows.working());

  postStarted = false;
  const cutRun = await runOnce(workflows, digest);
  const cut = await outputStep(workflows, cutRun.id, () => postStarted);
  const waitingRun = await runOnce(workflows, quiet);
  const waiting = await outputStep(workflows, waitingRun.id, ended);
  await close();
  database = new OpenBotDatabase(directory);
  await Effect.runPromise(database.initialize());
  database.connection
    .prepare("UPDATE workflow_steps SET status = 'running', ended_at = NULL, output = NULL WHERE step_id = ?")
    .run(waiting.id);
  database.connection
    .prepare("UPDATE workflow_runs SET status = 'running', ended_at = NULL WHERE run_id = ?")
    .run(waitingRun.id);
  database.connection
    .prepare(
      `INSERT INTO workflow_output_deliveries (step_id, connection_id, place_id, text, status, created_at, updated_at)
       VALUES (?, ?, ?, 'Kept before the restart.', 'pending', ?, ?)`,
    )
    .run(waiting.id, CONNECTION, PLACE, now, now);
  for (const { id, runId } of [pictureDone, latePicture]) {
    database.connection
      .prepare("UPDATE workflow_steps SET status = 'running', ended_at = NULL, output = NULL WHERE step_id = ?")
      .run(id);
    database.connection
      .prepare("UPDATE workflow_runs SET status = 'running', ended_at = NULL WHERE run_id = ?")
      .run(runId);
    database.connection
      .prepare("UPDATE workflow_output_deliveries SET status = 'pending', sent_at = NULL WHERE step_id = ?")
      .run(id);
  }
  library.delete("late-file");
  database.connection.prepare("UPDATE workflow_output_deliveries SET status = 'sending' WHERE step_id = ?").run(cut.id);
  database.close();
  database = new OpenBotDatabase(directory);
  answer = "posted";
  const postsRestart = report.posts.length;
  workflows = await open();
  await runCauseEffect(workflows.sweep());
  step = await outputStep(workflows, cutRun.id, ended);
  check(
    "after a restart a post that was on its way fails as uncertain and is not sent again",
    step.status === "failed" &&
      step.error === sourceText("error.workflow.outputUncertain") &&
      deliveryOf(step.id)?.status === "uncertain" &&
      !report.posts.slice(postsRestart).some((post) => post.markdown.includes("Three new competitors.")),
    { step, row: deliveryOf(step.id) },
  );
  step = await outputStep(workflows, waitingRun.id, ended);
  check(
    "after a restart a post that did not start is sent",
    step.status === "done" &&
      report.posts.slice(postsRestart).some((post) => post.markdown === "Kept before the restart."),
    { step, posts: report.posts.slice(postsRestart) },
  );
  step = await outputStep(workflows, pictureDone.runId ?? "", ended);
  check(
    "after a restart a picture post that did not start is sent with its picture",
    step.status === "done" &&
      report.posts
        .slice(postsRestart)
        .some((post) => post.markdown === "**Lunch**\n\nNew menu." && post.files.join() === "menu.png"),
    { step, posts: report.posts.slice(postsRestart) },
  );
  step = await outputStep(workflows, latePicture.runId ?? "", ended);
  check(
    "after a restart a picture with no text that is gone fails the step and posts nothing",
    step.status === "failed" &&
      step.error === sourceText("error.workflow.mediaInputMissing") &&
      deliveryOf(step.id)?.status === "failed" &&
      !report.posts.slice(postsRestart).some((post) => post.markdown === ""),
    { step, posts: report.posts.slice(postsRestart) },
  );
  check("both runs end", (await runEnd(workflows, cutRun.id)) === "failed");

  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await close().catch(() => {});
  await rm(directory, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "passed" : "FAILED"}: ${report.checks.length} checks; ${OUT}/report.json
`);
  if (report.failure)
    process.stderr.write(`${report.failure}
`);
  process.exitCode = report.passed ? 0 : 1;
}
