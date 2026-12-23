// The UI's "Move to another model" goes to the runner; the new session joins the old one's thread as its lead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { writeState } from "../lib/state.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { until } from "./helpers/runner-ctx.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const NATIVE = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5e";
const LABEL = sessionLabel(NATIVE);
const ADDRESS = `codex#${LABEL}`;
const NEXT = "claude#0123456789abcdef";
const base = "http://127.0.0.1:8798";
const post = (ui, action, body) => ui.handle(new Request(`${base}/api/${action}`, {
  method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
}), action);

async function openUi(t, { record = {}, handoff }) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator", TEMMO_PEERS: "codex,claude", stateDir: tempDir(fileEnd, "temmo-state-") });
  const cfg = loadConfig(env);
  const registry = join(cfg.stateDir, cfg.project, "registry");
  mkdirSync(registry, { recursive: true });
  writeState(join(registry, `${ADDRESS}.json`), {
    id: ADDRESS, sessionId: NATIVE, cwd: "/tmp", harness: "codex", event: "owned", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid),
  });
  writeOwned(cfg, { label: LABEL, address: ADDRESS, harness: "codex", model: "gpt-9", nativeId: NATIVE, project: cfg.project, status: "idle", run: null, approvals: [], ...record });
  const thread = { id: "th_00000000000000a1", project: cfg.project, title: "Parser", sessions: [ADDRESS], leadSession: ADDRESS, status: "active", worktree: "", createdAt: 1, updatedAt: 1 };
  const threadClient = () => ({
    list: async () => [structuredClone(thread)], get: async () => thread, sync: async () => ({}),
    moveSession: async (_id, session) => { thread.sessions.push(session); return thread; },
    update: async (_id, fields) => Object.assign(thread, fields),
  });
  const moves = [];
  const runner = () => ({ handoff: async (...args) => { moves.push(args); return handoff(cfg); } });
  const ui = createUi({ cfg, env, runner, threadClient });
  t.after(() => ui.close());
  return { ui, cfg, thread, moves };
}

test("a move puts the new session in the thread as its lead", async (t) => {
  const { ui, thread, moves } = await openUi(t, { handoff: () => ({ status: 200, body: { status: "moved", session: NEXT, from: ADDRESS } }) });
  const response = await post(ui, "handoff", { target: ADDRESS, switchTo: "claude:claude-opus-5-5" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).session, NEXT);
  assert.deepEqual(moves, [[ADDRESS, "claude:claude-opus-5-5"]]);
  assert.deepEqual(thread.sessions, [ADDRESS, NEXT]);
  assert.equal(thread.leadSession, NEXT);
});

test("a refused move reaches the operator as the runner's reason and changes no thread", async (t) => {
  const { ui, thread } = await openUi(t, { handoff: () => ({ status: 409, body: { error: "the session is in a turn" } }) });
  const response = await post(ui, "handoff", { target: ADDRESS, switchTo: "claude:claude-opus-5-5" });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /in a turn/);
  assert.equal(thread.leadSession, ADDRESS);
});

test("a session no runner holds is refused without asking one", async (t) => {
  const { ui, moves } = await openUi(t, { record: { status: "ended" }, handoff: () => ({ status: 200, body: {} }) });
  assert.equal((await post(ui, "handoff", { target: ADDRESS, switchTo: "claude" })).status, 404);
  assert.deepEqual(moves, []);
});

const timedOut = () => { throw Object.assign(new Error("runner request timed out"), { code: "ETIMEDOUT" }); };
const replace = (cfg) => writeOwned(cfg, { ...readOwned(cfg, LABEL), status: "ended", replacedBy: NEXT });

test("a move that finished while the request timed out is reported as moved", async (t) => {
  const { ui, thread } = await openUi(t, { handoff: (cfg) => { replace(cfg); timedOut(); } });
  const response = await post(ui, "handoff", { target: ADDRESS, switchTo: "claude:claude-opus-5-5" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).session, NEXT);
  assert.equal(thread.leadSession, NEXT);
});

test("a move still running at the timeout is reported as running, and the thread follows it later", async (t) => {
  const { ui, cfg, thread } = await openUi(t, { handoff: timedOut });
  const response = await post(ui, "handoff", { target: ADDRESS, switchTo: "claude:claude-opus-5-5" });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.session, undefined);
  assert.match(body.detail, /still running/);
  assert.equal(thread.leadSession, ADDRESS);
  replace(cfg);
  // The runner registers the new session, which is the change the UI server watches.
  writeState(join(cfg.stateDir, cfg.project, "registry", `${NEXT}.json`), { id: NEXT, sessionId: "next", cwd: "/tmp", harness: "claude", event: "owned", seenAt: Date.now() });
  await until(() => thread.leadSession === NEXT, "the thread to follow", 10_000);
  assert.ok(thread.sessions.includes(NEXT));
});
