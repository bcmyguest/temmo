// One waiting list (web/lib/attention.js waitingItems): the snapshot's lists and its attention counts come from it, and a
// build review joins it without a phone notification.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { broadcastTopic, loadProjects, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { writeState } from "../lib/state.ts";
import { addTask, askTask, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { attentionCount, waitingItems } from "../web/lib/attention.js";
import { needsYou } from "../web/lib/thread-groups.ts";
import { createHostedUi } from "../web/server/hosted.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { reviewFixture } from "./helpers/review-fixture.mjs";
import { scaled } from "./helpers/time.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const NOW = 1_800_000_000_000;

test("the list holds what the count counts: prompts, one run request, every task question, reviews; not expired ones", () => {
  const agents = [
    { id: "a", online: true, pending: [{ key: "open" }, { key: "expired", expiresAt: NOW - 1 }] },
    { id: "b", online: true, waiting: true },
    { id: "crashed", online: false, offlineReason: "exited", waiting: true },
    { id: "gone", gone: true },
  ];
  const questions = [{ key: "asked", by: "a" }, { key: "unlisted-asker", by: "z" }, { key: "crashed-asker", by: "crashed", owner: "gone" }, { key: "gone-asker", by: "gone" }];
  const others = [{ key: "review" }, { key: "old", expiresAt: NOW - 1 }];
  const items = waitingItems(agents, NOW, questions, others);
  assert.deepEqual(items.map(item => item.key ?? item.kind + " " + item.from), ["open", "RunRequest b", "asked", "unlisted-asker", "crashed-asker", "gone-asker", "review"]);
  assert.equal(attentionCount(agents, NOW, questions, others), items.length);
});

test("a crashed or gone session keeps the prompts that work without it, and loses the tool permission nothing would receive", () => {
  const approval = tool => ({ key: tool, kind: "Approval", approval: { tool } });
  const pending = [{ key: "question", kind: "Question" }, approval("ask_question"), approval("usage_limit"), approval("sandbox_change"), approval("Bash")];
  for (const agent of [{ id: "x", online: false, offlineReason: "exited", pending }, { id: "x", gone: true, pending }])
    assert.deepEqual(waitingItems([agent], NOW).map(item => item.key), ["question", "ask_question", "usage_limit", "sandbox_change"]);
});

test("a session waiting at its terminal puts its thread in Waiting on you", () => {
  assert.equal(needsYou({ id: "claude#1", online: true, pending: [{ kind: "Approval", approval: { terminal: true } }] }, [], NOW), true);
});

test("a crashed asker's questions and a terminal prompt are listed and counted, and the crashed session's tool permission is not", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-waiting-lost-");
  const root = path.join(home, "project"), LIVE = sessionLabel("live"), CRASHED = sessionLabel("crashed");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state") };
  const [cfg] = loadProjects(env, { host: "operator" });
  for (const [label, sessionId] of [[LIVE, "live"], [CRASHED, "crashed"]]) writeState(path.join(cfg.stateDir, "demo", "registry", `claude#${label}.json`), {
    id: "claude#" + label, sessionId, cwd: root, harness: "claude", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid) });
  writeState(path.join(cfg.stateDir, "demo", "owned", CRASHED + ".json"), { v: 1, label: CRASHED, address: "claude#" + CRASHED, peer: "claude", session: CRASHED,
    status: "running", cwd: root, updatedAt: Date.now(), down: { reason: "the claude harness exited", at: Date.now() } });
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "alpha", title: "Alpha" }, 1);
  askTask(doc, "alpha", { text: "Ship it?", options: ["Yes", "No"], by: "claude#" + CRASHED }, 2000);
  writeStore(taskStoreFile("demo", env), doc);
  const card = (session, kind, id, tool) => fake.inject(broadcastTopic("demo"), JSON.stringify({ v: 1, kind, from: "claude", session, harness: "claude", id, tool,
    summary: "make deploy", expiresAt: Date.now() + 600_000, ...(kind === "approval-view" ? { mode: "terminal" } : {}) }));
  card(CRASHED, "approval", "aaaaaaaaaaaa", "Bash");
  card(CRASHED, "approval", "bbbbbbbbbbbb", "ask_question");
  card(LIVE, "approval-view", "cccccccccccc", "Bash");
  const ui = createUi({ projects: [cfg], env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const data = await stateWhere(ui, "project=demo", state => state.decisions?.some(item => item.key === "cccccccccccc"), ctrl.signal);
  assert.equal(data.agents.find(agent => agent.id === "claude#" + CRASHED).offlineReason, "the claude harness exited");
  assert.deepEqual(data.taskDecisions.map(item => item.key), ["task:alpha"]);
  assert.deepEqual(data.decisions.map(item => [item.key, item.approval.terminal === true]).sort(), [["bbbbbbbbbbbb", false], ["cccccccccccc", true]]);
  assert.equal(data.projectAttention, 3);
});

test("the snapshot's count is the length of its lists, with the decidable review in both, the moved one in neither, and no push for it", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-waiting-");
  const root = path.join(home, "project");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  mkdirSync(path.join(home, "other"));
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([
    { root, project: "demo", url: fake.url, peers: "claude" }, { root: path.join(home, "other"), project: "other", url: fake.url, peers: "claude" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state") };
  const doc = reviewFixture(root);
  addTask(doc, { id: "alpha", title: "Alpha" }, 1);
  askTask(doc, "alpha", { text: "Ship it?", options: ["Yes", "No"], by: "claude#aabbccddeeff0011" }, 2000);
  writeStore(taskStoreFile("demo", env), doc);
  fake.inject(broadcastTopic("demo"), "Question from claude\n\nMerge now?\n\nReply in this topic: reply 123456789abc YOUR ANSWER");
  const pushes = [];
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, push: { notify: async (key, payload) => { pushes.push(payload.body); return {}; } } });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });

  const total = data => data.decisions.length + data.taskDecisions.length + data.reviewDecisions.length;
  for (const view of ["view=home", "project=demo", "project=other"]) {
    const data = await stateWhere(ui, view, state => state.decisions?.length === 1, ctrl.signal);
    assert.deepEqual(data.reviewDecisions.map(item => [item.kind, item.project, item.task.id, item.taskRow.review.stale]), [["Review", "demo", "sidebar-width", false]]);
    assert.equal(data.taskDecisions.length, 1);
    assert.equal(data.attention, total(data));
    assert.equal(data.projects.find(item => item.id === "demo").waiting, 3);
    assert.equal(data.projects.find(item => item.id === "other").waiting, undefined);
  }

  // The question pushes, so by its arrival a push for the review, already waiting when the UI started, would have gone out.
  const deadline = Date.now() + scaled(10_000);
  while (!pushes.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(pushes, ["Merge now?"]);

  const base = "http://127.0.0.1:8795";
  const { review } = doc.tasks.find(task => task.id === "sidebar-width");
  const res = await ui.handle(new Request(base + "/api/review", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ project: "demo", id: "sidebar-width", decision: "return", note: "Cover the empty case", commit: review.commit, submission: review.submission }) }), "review");
  assert.ok(res.ok, await res.text());
  const after = await stateWhere(ui, "view=home", state => state.reviewDecisions?.length === 0, ctrl.signal);
  assert.equal(after.attention, 2);
  assert.equal(after.attention, total(after));
});

test("a hosted server lists and counts a usage-limit card, marked for the agent machine", async (t) => {
  const broker = await startFakeNtfy();
  t.after(() => broker.close());
  const stateDir = tempDir(t, "temmo-waiting-hosted-");
  const projects = [{ owner: "alice", project: "alice-repo", token: "alice-token", enabled: true, peers: ["claude"], url: broker.url, timeoutMs: 2000, stateDir }];
  const hostedUi = createHostedUi({ auth: { user: () => ({ login: "alice" }) }, projects, stateDir, origin: "https://hosted.example.test", createUi });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); hostedUi.close(); });
  broker.inject(broadcastTopic("alice-repo"), JSON.stringify({ v: 1, kind: "approval", from: "claude", session: sessionLabel("live"), harness: "claude", id: "dddddddddddd",
    tool: "usage_limit", summary: "Claude hit its limit.", expiresAt: Date.now() + 600_000 }));
  const data = await stateWhere(hostedUi, "project=alice-repo", state => state.decisions?.length === 1, ctrl.signal);
  assert.equal(data.decisions[0].onMachine, true);
  assert.equal(data.projectAttention, 1);
});
