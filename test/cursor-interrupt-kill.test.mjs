// The Cursor adapter must end an agent that ignores an interrupt, as the general ACP adapter does: the runner's close
// waits for the run to end, so a run the agent never ends would otherwise keep its process on the host forever.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEAF = path.join(HERE, "helpers", "fake-cursor-agent-ignores.mjs");
chmodSync(DEAF, 0o755);

function setup(t) {
  const home = tempDir({ after }, "temmo-cursor-interrupt-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TEMMO_CURSOR_BIN: DEAF,
    FAKE_CURSOR_LOG: path.join(home, "cursor.log"),
  };
  return { home, root, env };
}

function ctxFor(signal = new AbortController().signal) {
  const events = [];
  const logs = [];
  return { events, logs, emit: (e) => events.push(e), log: (m) => logs.push(m), signal };
}

async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const lines = (env) => (existsSync(env.FAKE_CURSOR_LOG) ? readFileSync(env.FAKE_CURSOR_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("an interrupted run the Cursor agent never ends is ended by killing the agent", async (t) => {
  const s = setup(t);
  const adapter = cursorAdapter({ env: s.env });
  const ctx = ctxFor();
  const handle = await adapter.open({ project: "demo", cwd: s.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: s.env }, ctx);
  t.after(async () => { await handle.close(); await adapter.shutdown(); });
  await handle.send({ text: "hang" });
  await until(() => lines(s.env).some((e) => e.kind === "rpc" && e.method === "session/prompt"), "the prompt to arrive");
  const { pid } = lines(s.env).find((e) => e.kind === "argv");
  assert.ok(alive(pid), "the agent runs");
  await handle.interrupt();
  // The general ACP adapter kills the agent CANCEL_GRACE_MS (5 s) after an interrupt the run never answers, plus the
  // 2 s SIGKILL grace; the poll covers that window with slack and fails today, when nothing ever kills it.
  await until(() => !alive(pid), `the agent that ignores the interrupt to be gone`, 20_000);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  // The killed process ends the connection, so the open run reports its end instead of hanging the close.
  const error = await until(() => ctx.events.find((e) => e.type === EventType.RUN_ERROR), "the run to end with the process");
  assert.match(error.message, /exited \(SIGKILL\)/);
});
