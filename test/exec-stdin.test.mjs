// The stdin meter of one `openshell sandbox exec` client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BOOTSTRAP, runProgram } from "../lib/code-run.ts";
import { EXEC_STDIN_MAX, jsonBytes, limitStdin, TURN_SPARE } from "../lib/exec-stdin.ts";
import { claudeSpawner } from "../runner/adapters/cli-sandbox.ts";
import codexAdapter, { APP_SERVER_ARGS } from "../runner/adapters/codex.ts";
import { permissionSettings } from "../runner/contract.ts";
import { tempDir } from "./helpers/tmp.mjs";

const LIMITED = fileURLToPath(new URL("./helpers/limited-exec.mjs", import.meta.url));
const OPENSHELL = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
const CODEX = fileURLToPath(new URL("./helpers/fake-codex-app-server.mjs", import.meta.url));

function fakeClient() {
  const written = [];
  const killed = [];
  const stdin = { write: (chunk) => { written.push(chunk); return true; } };
  return { child: { stdin, kill: (signal) => { killed.push(signal); return true; } }, written, killed };
}

test("the meter counts bytes, and refuses whole the write that would cross the limit", () => {
  const { child, written, killed } = fakeClient();
  const meter = limitStdin(child);
  assert.equal(child.stdin.write("é".repeat((EXEC_STDIN_MAX - TURN_SPARE) / 2)), true);
  assert.equal(meter.fits(TURN_SPARE), true);
  assert.equal(meter.fits(1, TURN_SPARE), false);
  assert.equal(meter.full, false);
  let refused;
  assert.equal(child.stdin.write(Buffer.alloc(TURN_SPARE + 1), (error) => { refused = error; }), false);
  assert.match(refused.message, /4 MiB/);
  assert.equal(written.length, 1);
  assert.deepEqual(killed, ["SIGTERM"]);
  assert.equal(meter.full, true);
  assert.equal(meter.fits(0), false);
});

test("a write that ends exactly at the limit passes", () => {
  const { child, written } = fakeClient();
  const meter = limitStdin(child);
  child.stdin.write(Buffer.alloc(EXEC_STDIN_MAX));
  assert.equal(written.length, 1);
  assert.equal(meter.full, false);
});

test("jsonBytes counts escapes", () => assert.equal(jsonBytes("\u0001"), 8));

test("run_code: answers past the limit become plain errors, and the program goes on", async () => {
  const code = `const out = [];
    for (let n = 0; n < 6; n++) out.push(await ai.task_list({}).then((r) => r.text.length, (e) => e.message));
    return out;`;
  const run = await runProgram({ argv: [process.execPath, LIMITED, process.execPath, "-e", BOOTSTRAP], code, callTool: async () => ({ text: "x".repeat(1_000_000) }) });
  assert.equal(run.ok, true, run.error);
  assert.deepEqual(run.value.slice(0, 4), Array(4).fill(1_000_000));
  for (const text of run.value.slice(4)) assert.match(text, /answer is too large/);
});

// pi and Cursor are covered whole in runner-exec-stdin-limit and exec-stdin-keep-sandbox.
test("a sandboxed Claude process is metered", async (t) => {
  const dir = tempDir(t, "temmo-exec-stdin-");
  const idle = () => spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: "pipe" });
  const made = claudeSpawner({ openshell: "openshell", env: process.env, sandbox: "s", workdir: "/w", log: () => {}, spawn: idle });
  assert.equal(made.stdin(), undefined);
  const abort = new AbortController();
  const child = made.spawner({ command: "claude", args: [], cwd: dir, env: process.env, signal: abort.signal });
  assert.equal(made.stdin().fits(EXEC_STDIN_MAX), true);
  child.stdin.write("12345");
  assert.equal(made.stdin().fits(EXEC_STDIN_MAX), false);
  child.kill("SIGKILL");
});

test("a sandboxed Codex handle is metered, and one on the host is not", async (t) => {
  const home = tempDir(t, "temmo-exec-stdin-codex-");
  const env = { PATH: process.env.PATH, HOME: home, FAKE_CODEX_LOG: path.join(home, "codex.log") };
  const adapter = codexAdapter({ command: { file: process.execPath, args: [CODEX, ...APP_SERVER_ARGS] } });
  t.after(() => adapter.shutdown());
  const ctx = { emit() {}, log() {}, signal: new AbortController().signal };
  const open = (place, sandboxArgv) => adapter.open({ project: "demo", cwd: "/tmp", place, permissionMode: "full-access", permission: permissionSettings("codex", "full-access", "openshell").settings, env, sandboxArgv }, ctx);
  const boxed = await open("openshell", [OPENSHELL, "sandbox", "exec", "--no-tty", "-n", "fake", "--", "node", path.relative(process.cwd(), CODEX), ...APP_SERVER_ARGS]);
  assert.equal(boxed.stdin.fits(1000), true);
  assert.equal(boxed.stdin.fits(EXEC_STDIN_MAX), false, "the handshake counts");
  assert.equal((await open("folder")).stdin, undefined);
});
