// Host full-access reads TEMMO_ALLOW_HOST_AGENT from the runner's own env: the session env is built with childEnv,
// which strips every TEMMO_* key, so the adapter must not look for the allowance there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { childEnv } from "../lib/sessions/launch.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CURSOR = path.join(HERE, "helpers", "fake-cursor-agent.mjs");
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(CURSOR, 0o755);
chmodSync(OPENSHELL, 0o755);

// The runner's own env, with a scratch HOME in a temp dir so nothing reads the operator's config.
function runnerEnv(t, extra = {}) {
  const home = tempDir(t, "temmo-cursor-host-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TEMMO_CURSOR_BIN: CURSOR,
    TEMMO_OPENSHELL_BIN: OPENSHELL,
    FAKE_CURSOR_LOG: path.join(home, "cursor.log"),
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"),
    FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
    FAKE_SANDBOX_CURSOR_BIN: CURSOR,
    ...extra,
  };
  return { root, env };
}

function ctxFor(signal = new AbortController().signal) {
  const events = [];
  const logs = [];
  return { events, logs, emit: (e) => events.push(e), log: (m) => logs.push(m), signal };
}

// Polls a completion invariant until a deadline; never a fixed sleep.
async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const readLines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const cursorArgvs = (env) => readLines(env.FAKE_CURSOR_LOG).filter((e) => e.kind === "argv");
const optionsFor = (t, extra = {}) => ({
  project: "demo", cwd: t.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: childEnv(t.env), ...extra,
});

test("host full-access reads the allowance from the runner's env, not the stripped session env", async (t) => {
  const runner = runnerEnv(t, { TEMMO_ALLOW_HOST_AGENT: "1" });
  // The runner builds a session's env with childEnv, which strips TEMMO_ALLOW_HOST_AGENT out of it.
  assert.equal(childEnv(runner.env).TEMMO_ALLOW_HOST_AGENT, undefined);
  const adapter = cursorAdapter({ env: runner.env });
  const ctx = ctxFor();
  const handle = await adapter.open(optionsFor(runner, { permissionMode: "full-access", permission: { force: true } }), ctx);
  const argv = await until(() => cursorArgvs(runner.env).at(-1), "the cursor argv");
  assert.deepEqual(argv.args, ["--trust", "--force", "acp"]);
  await handle.close();
  await adapter.shutdown();
});

test("host full-access is still refused when the runner's env lacks the allowance", async (t) => {
  const runner = runnerEnv(t);
  const adapter = cursorAdapter({ env: runner.env });
  await assert.rejects(
    adapter.open(optionsFor(runner, { permissionMode: "full-access", permission: { force: true } }), ctxFor()),
    /TEMMO_ALLOW_HOST_AGENT=1/,
  );
  assert.equal(cursorArgvs(runner.env).length, 0);
  await adapter.shutdown();
});

test("the allowance is the runner's setting alone; a session env cannot grant it", async (t) => {
  const runner = runnerEnv(t);
  const adapter = cursorAdapter({ env: runner.env });
  const sessionEnv = { ...childEnv(runner.env), TEMMO_ALLOW_HOST_AGENT: "1" };
  await assert.rejects(
    adapter.open({ ...optionsFor(runner), env: sessionEnv, permissionMode: "full-access", permission: { force: true } }, ctxFor()),
    /TEMMO_ALLOW_HOST_AGENT=1/,
  );
  assert.equal(cursorArgvs(runner.env).length, 0);
  await adapter.shutdown();
});

// A record the runner holds for a full-access host session; the resume env is what the runner passes (childEnv-based).
const recordFor = (t) => ({
  v: 1, label: "x", address: "cursor#x", workflowId: "session-x", harness: "cursor", nativeId: "fake-cursor-session",
  project: "demo", cwd: t.root, place: "folder", permissionMode: "full-access", status: "idle", run: null, approvals: [],
  createdAt: 0, updatedAt: 0,
});

test("resuming a full-access host session reads the allowance from the runner's env", async (t) => {
  const runner = runnerEnv(t, { TEMMO_ALLOW_HOST_AGENT: "1" });
  const adapter = cursorAdapter({ env: runner.env });
  const handle = await adapter.resume(recordFor(runner), ctxFor(), childEnv(runner.env));
  assert.equal(handle.nativeId, "fake-cursor-session");
  const argv = await until(() => cursorArgvs(runner.env).at(-1), "the resumed cursor argv");
  assert.deepEqual(argv.args, ["--trust", "--force", "acp"]);
  await handle.close();
  await adapter.shutdown();
});

test("resuming a full-access host session is refused when the runner's env lacks the allowance", async (t) => {
  const runner = runnerEnv(t);
  const adapter = cursorAdapter({ env: runner.env });
  await assert.rejects(adapter.resume(recordFor(runner), ctxFor(), childEnv(runner.env)), /TEMMO_ALLOW_HOST_AGENT=1/);
  assert.equal(cursorArgvs(runner.env).length, 0);
  await adapter.shutdown();
});
