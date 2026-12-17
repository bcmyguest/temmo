// request_pr needs a summary: refused without one, the summary opens the PR body, and it is recorded as progress on the
// session's building task (docs/approvals.md, .harness/stages/pr.md).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { test, after as afterAll } from "node:test";
import { fileURLToPath } from "node:url";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { PR_BODY_MAX, PR_SUMMARY_MAX, prBody, requestPullRequest, summaryProblem } from "../lib/sandbox-pr.ts";
import { addTask, ownTask, readStore, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { scaled } from "./helpers/time.mjs";

const LABEL = "aabbccddeeff0123";
const SUMMARY = "Adds a required summary to request_pr: refused without one, first in the PR body.";
const NOTE = "node --test test/request-pr-summary.test.mjs: 4 pass";

test("summaryProblem refuses a missing, blank, non-string or over-long summary and names the field", () => {
  for (const bad of [undefined, "", "   ", 42]) assert.match(summaryProblem(bad), /request_pr needs summary/);
  assert.match(summaryProblem("x".repeat(PR_SUMMARY_MAX + 1)), /summary is over 300 characters/);
  assert.equal(summaryProblem("x".repeat(PR_SUMMARY_MAX)), null);
  assert.equal(summaryProblem("  what changed  "), null);
});

test("prBody puts the summary first, then the note, and caps the whole body", () => {
  assert.equal(prBody(SUMMARY, NOTE), `${SUMMARY}\n\n${NOTE}`);
  assert.equal(prBody(SUMMARY, ""), SUMMARY);
  assert.equal(prBody(SUMMARY, undefined), SUMMARY);
  const long = prBody("s", "n".repeat(1000));
  assert.equal(long.length, PR_BODY_MAX);
  assert.ok(long.startsWith("s\n\n"));
});

// A repo with projects.json and an isolated task store, as the bus and the MCP server read them.
function storeEnv(t, fake, { tasks = [] } = {}) {
  const home = tempDir(t, "temmo-pr-summary-");
  const root = path.join(home, "repo");
  mkdirSync(root);
  mkdirSync(path.join(home, "config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, "config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude" }]));
  const env = { ...peerEnv(fake, { peer: "claude", stateDir: path.join(home, "state") }), XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"), HOME: home };
  const store = taskStoreFile("demo", env);
  const doc = { v: 1, tasks: [] };
  for (const { id, status, owner } of tasks) {
    addTask(doc, { id, title: id, status }, 1);
    if (owner) ownTask(doc, id, owner, 1);
  }
  mkdirSync(path.dirname(store), { recursive: true });
  writeStore(store, doc);
  return { env, store };
}

test("request_pr refuses without a summary before it records or publishes anything", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "claude" })), session: LABEL };
  await assert.rejects(requestPullRequest(cfg, { note: NOTE }, { env: {}, owned: true, ackSeconds: 0.2 }), /request_pr needs summary/);
  await assert.rejects(requestPullRequest(cfg, { summary: "   ", note: NOTE }, { env: {}, owned: false }), /request_pr needs summary/);
  assert.equal(fake.state.publishes.length, 0);
});

test("a runner-owned request sends the summary first in the PR body and records it on the building task", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, store } = storeEnv(t, fake, { tasks: [
    { id: "mine", status: "building", owner: `claude#${LABEL}` },
    { id: "theirs", status: "building", owner: "claude#1122334455667788" },
  ] });
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "claude" })), session: LABEL };
  // No runner answers, so the call falls back to the card; the envelope it published is what the runner would get.
  const result = await requestPullRequest(cfg, { summary: SUMMARY, note: NOTE }, { env, owned: true, ackSeconds: 0.2 });
  assert.equal(result.status, "card");
  assert.equal(result.notes, undefined, "a recorded progress needs no note");
  const tasks = readStore(store).tasks;
  assert.deepEqual(tasks.find((task) => task.id === "mine").progress.map((p) => p.text), [SUMMARY]);
  assert.deepEqual(tasks.find((task) => task.id === "theirs").progress, []);
  const envelopes = fake.state.publishes.map((p) => { try { return parseWireEnvelope(p.message); } catch { return null; } });
  const request = envelopes.find((e) => e?.kind === "pr-request");
  assert.equal(request.note, prBody(SUMMARY, NOTE), "the runner's body starts with the summary");
  const card = envelopes.find((e) => e?.kind === "approval" && e.tool === "create_pr");
  assert.ok(card.summary.startsWith(`${SUMMARY}\n\n`), "the operator's card shows the summary first");
});

test("a session with no building task still opens its PR and says its summary went to the PR only", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env } = storeEnv(t, fake, { tasks: [{ id: "queued", status: "open", owner: `claude#${LABEL}` }] });
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "claude" })), session: LABEL };
  const result = await requestPullRequest(cfg, { summary: SUMMARY, note: NOTE }, { env, owned: false });
  assert.equal(result.status, "card");
  assert.deepEqual(result.notes, ["no building task is owned by this session; the summary went to the PR only"]);
  const card = fake.state.publishes.map((p) => parseWireEnvelope(p.message)).find((e) => e?.tool === "create_pr");
  assert.equal(card.summary, prBody(SUMMARY, NOTE));
});

test("a broken task store does not refuse the PR: the summary is still in the body and the result says why", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, store } = storeEnv(t, fake);
  writeFileSync(store, "{not json");
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "claude" })), session: LABEL };
  const result = await requestPullRequest(cfg, { summary: SUMMARY, note: NOTE }, { env, owned: false });
  assert.equal(result.status, "card");
  assert.match(result.notes[0], /task store unavailable/);
  const card = fake.state.publishes.map((p) => parseWireEnvelope(p.message)).find((e) => e?.tool === "create_pr");
  assert.ok(card.summary.startsWith(SUMMARY));
});

test("the MCP request_pr tool requires summary and refuses a call without it, naming the field", { timeout: scaled(15000) }, async (t) => {
  const fake = await startFakeNtfy();
  const { env } = storeEnv(t, fake);
  const script = fileURLToPath(new URL("../scripts/temmo-mcp.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, "claude"], { env, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { child.kill(); return fake.close(); });
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const rpc = async (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return JSON.parse((await output.next()).value).result;
  };
  const tools = (await rpc(1, "tools/list", {})).tools;
  const prTool = tools.find((tool) => tool.name === "request_pr");
  assert.ok(prTool.inputSchema.required.includes("summary"));
  assert.equal(prTool.inputSchema.properties.summary.maxLength, PR_SUMMARY_MAX);
  const refused = await rpc(2, "tools/call", { name: "request_pr", arguments: { session: LABEL, note: NOTE } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /summary/);
});
