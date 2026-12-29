// Every sync-back step (each `openshell sandbox exec`, download and upload) runs through runTool, and its timeout is
// the only limit a landing step has. A tool killed at its limit can leave a process holding its stdout/stderr; 'close'
// then waits on that pipe forever, the step never ends, the sync-back never returns, and the session whose turn ended
// stays running past the stall watchdog (which skips a landing) and Stop (which answers idle for one). This file pins
// the kill to an end: a step fails at its limit, with a clear reason, and what the tool wrote still reaches the caller.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runTool } from "../lib/sandbox.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

// Waits for check until it is truthy or ms pass; a fixed sleep would hide a step that only sometimes hangs.
async function settles(check, ms, what) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await delay(25);
  }
  assert.fail(`timed out waiting for ${what}`);
}

// A tool that hangs and leaves a grandchild holding its inherited stdio, as a tool whose remote shell outlives it does.
function leakScript(home, pidFile) {
  const script = path.join(home, "leak.mjs");
  writeFileSync(script, `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const held = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: "inherit" });
writeFileSync(${JSON.stringify(pidFile)}, String(held.pid));
setInterval(() => {}, 1000);
`);
  return script;
}

// The grandchild outlives the killed tool and reparents to init; nothing else reaps it.
function killHeld(pidFile) {
  try {
    if (existsSync(pidFile)) process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  } catch { /* it exited on its own */ }
}

test("a landing step whose tool hangs and leaves a process holding its pipe ends at its limit, not never", async () => {
  const home = tempDir(fileEnd, "temmo-runtool-hang-");
  const pidFile = path.join(home, "leak.pid");
  const script = leakScript(home, pidFile);
  let result;
  const done = runTool(process.execPath, [script], { env: { HOME: home, PATH: process.env.PATH }, timeoutMs: 300 })
    .then((run) => { result = run; });
  try {
    await settles(() => result !== undefined, 15_000, "the killed step to end");
    await done;
    assert.notEqual(result.code, 0, "a tool killed at its limit does not report success");
    assert.match(result.stderr, /killed/, "the failure says the tool was killed");
  } finally {
    killHeld(pidFile);
  }
});

test("a tool killed at its limit still reports what it wrote before the hang", async () => {
  const home = tempDir(fileEnd, "temmo-runtool-dying-");
  const pidFile = path.join(home, "leak2.pid");
  const script = leakScript(home, pidFile);
  writeFileSync(script, `${readFileSync(script, "utf8")}\nprocess.stderr.write("last words before the hang\\n");\n`);
  let result;
  const done = runTool(process.execPath, [script], { env: { HOME: home, PATH: process.env.PATH }, timeoutMs: 300 })
    .then((run) => { result = run; });
  try {
    await settles(() => result !== undefined, 15_000, "the killed step to end");
    await done;
    assert.match(result.stderr, /last words before the hang/, "the tool's own last words reach the caller");
  } finally {
    killHeld(pidFile);
  }
});

test("a tool that finishes within its limit is untouched by the kill", async () => {
  const home = tempDir(fileEnd, "temmo-runtool-fine-");
  const run = await runTool(process.execPath, ["-e", "process.stdout.write('done')"], { env: { HOME: home, PATH: process.env.PATH }, timeoutMs: 30_000 });
  assert.equal(run.code, 0);
  assert.equal(run.stdout, "done");
  assert.equal(run.stderr, "");
});
