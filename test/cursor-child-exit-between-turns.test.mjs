// The Cursor adapter must report a CLI that dies between turns, as the general ACP adapter does
// (runner/adapters/acp.ts): the runner marks the session offline and its next input restarts the session,
// instead of a dead connection accepting messages that never arrive.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The deaf fake answers ordinary prompts and logs its argv with the pid, so a test can kill it.
const DEAF = path.join(HERE, "helpers", "fake-cursor-agent-ignores.mjs");
const FAKE = path.join(HERE, "helpers", "fake-cursor-agent.mjs");
chmodSync(DEAF, 0o755);

function setup(t, extra = {}) {
  const home = tempDir({ after }, "temmo-cursor-exit-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TEMMO_CURSOR_BIN: DEAF,
    FAKE_CURSOR_LOG: path.join(home, "cursor.log"),
    ...extra,
  };
  return { home, root, env };
}

function ctxFor(signal = new AbortController().signal) {
  const events = [];
  const logs = [];
  const exits = [];
  return {
    events, logs, exits, emit: (e) => events.push(e), log: (m) => logs.push(m), signal,
    exited: (reason) => exits.push(reason),
  };
}

async function until(check, what, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const lines = (env) => (existsSync(env.FAKE_CURSOR_LOG) ? readFileSync(env.FAKE_CURSOR_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const optionsFor = (t) => ({
  project: "demo", cwd: t.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: t.env,
});
const finished = (ctx) => ctx.events.find((e) => e.type === EventType.RUN_FINISHED);

test("a CLI that dies between turns is reported, and the next message fails clearly instead of vanishing", async (t) => {
  const s = setup(t);
  const adapter = cursorAdapter({ env: s.env });
  const ctx = ctxFor();
  const handle = await adapter.open(optionsFor(s), ctx);
  t.after(async () => { await handle.close(); await adapter.shutdown(); });
  await handle.send({ text: "hello" });
  await until(() => finished(ctx), "the first run to finish");
  // The fake agent this test started, by the pid it logged, dies on its own between turns.
  const { pid } = lines(s.env).find((e) => e.kind === "argv");
  process.kill(pid, "SIGKILL");
  const [reason] = await until(() => (ctx.exits.length ? ctx.exits : null), "the exit to be reported");
  assert.match(reason, /cursor-agent acp exited \(SIGKILL\)/);
  // The next message does not vanish: it fails with the exit, so the runner can restart the session.
  await assert.rejects(handle.send({ text: "two" }), /exited/);
  assert.equal(ctx.exits.length, 1, "the exit is reported once");
});

test("a message sent after the idle CLI died is not accepted and lost", async (t) => {
  const s = setup(t);
  const adapter = cursorAdapter({ env: s.env });
  const ctx = ctxFor();
  const handle = await adapter.open(optionsFor(s), ctx);
  t.after(async () => { await handle.close(); await adapter.shutdown(); });
  // The CLI dies while the session sits idle, before any turn ran.
  const { pid } = lines(s.env).find((e) => e.kind === "argv");
  process.kill(pid, "SIGKILL");
  const [reason] = await until(() => (ctx.exits.length ? ctx.exits : null), "the idle death to be reported");
  assert.match(reason, /cursor-agent acp exited \(SIGKILL\)/);
  await assert.rejects(handle.send({ text: "still there?" }), /exited/);
  // No run started on the dead connection: the message is refused, never swallowed.
  assert.equal(ctx.events.find((e) => e.type === EventType.RUN_STARTED), undefined);
  assert.equal(ctx.exits.length, 1, "the death is reported once");
});

test("a normal close and a refused start do not report an exit", async (t) => {
  const s = setup(t);
  const adapter = cursorAdapter({ env: s.env });
  const ctx = ctxFor();
  const handle = await adapter.open(optionsFor(s), ctx);
  await handle.close();
  // A session/new the agent refuses is an error of the start, not a death to report.
  const failing = setup(t, { TEMMO_CURSOR_BIN: FAKE, FAKE_CURSOR_NEW_ERROR: "Authentication required" });
  const failingAdapter = cursorAdapter({ env: failing.env });
  await assert.rejects(failingAdapter.open(optionsFor(failing), ctxFor()), /Authentication required/);
  await Promise.all([adapter.shutdown(), failingAdapter.shutdown()]);
  assert.equal(ctx.exits.length, 0, "a closed session and a refused start are not exits");
});
