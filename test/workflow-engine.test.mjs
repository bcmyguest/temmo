// The workflow engine default: dbos unless TEMMO_WORKFLOW_ENGINE or defaults.json names sqlite. The runner tests here
// name the engine explicitly and point at a closed port, so none of them reaches a live Postgres.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { configDir } from "../lib/config.ts";
import { openWorkflows, resolveWorkflowEngine } from "../lib/workflows.ts";

const MAIN = fileURLToPath(new URL("../runner/main.mjs", import.meta.url));

// Scratch homes are removed when the file ends, so a failed run leaves nothing behind.
const scratchDirs = [];
after(() => { for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true }); });
function scratch(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
}

// Config and state live under a fresh HOME so no developer's defaults.json leaks in.
function envFor(home, extra = {}) {
  // The node binary may need its shared libraries from LD_LIBRARY_PATH (the sandbox's toolchain does).
  return { PATH: process.env.PATH, ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_STATE_HOME: path.join(home, ".state"), TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_AUTO_DEPLOY: "0", TEMMO_RUNNER_HARNESSES: "none", TEMMO_RUNNER_SOCKET: path.join(home, "runner.sock"), ...extra };
}

async function closedPort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return String(port);
}

function runMain(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN], { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const end = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`runner did not exit: ${stderr}`)); }, 20_000);
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("exit", (code) => { clearTimeout(end); resolve({ code, stderr }); });
  });
}

test("an unconfigured runner resolves its workflow engine to dbos", () => {
  const home = scratch("temmo-engine-default-");
  assert.equal(resolveWorkflowEngine(envFor(home)), "dbos");
});

test("defaults.json workflowEngine and TEMMO_WORKFLOW_ENGINE override the dbos default, env first", () => {
  const home = scratch("temmo-engine-config-");
  const env = envFor(home);
  mkdirSync(configDir(env), { recursive: true });
  writeFileSync(path.join(configDir(env), "defaults.json"), JSON.stringify({ workflowEngine: "sqlite" }));
  assert.equal(resolveWorkflowEngine(env), "sqlite");
  assert.equal(resolveWorkflowEngine({ ...env, TEMMO_WORKFLOW_ENGINE: "dbos" }), "dbos");
});

test("an explicit sqlite engine resolves to sqlite and opens the durable log", async () => {
  const home = scratch("temmo-engine-sqlite-");
  const env = envFor(home, { TEMMO_WORKFLOW_ENGINE: "sqlite" });
  assert.equal(resolveWorkflowEngine(env), "sqlite");
  const wf = await openWorkflows({ engine: "sqlite", file: path.join(home, "runner.db") });
  try {
    assert.equal(wf.isAsync, true);
    assert.equal(await wf.status("nope"), null);
  } finally {
    await wf.close();
  }
});

test("an unknown engine name is refused, not silently sent to dbos", () => {
  const home = scratch("temmo-engine-unknown-");
  assert.throws(() => resolveWorkflowEngine(envFor(home, { TEMMO_WORKFLOW_ENGINE: "postgres" })), /workflow engine postgres is unknown; use dbos or sqlite/);
});

test("the runner with no engine and Postgres down exits 1 with one plain line naming temmo postgres up", async () => {
  const home = scratch("temmo-engine-pgdown-");
  const port = await closedPort();
  const { code, stderr } = await runMain(envFor(home, { TEMMO_PG_HOST: "127.0.0.1", TEMMO_PG_PORT: port }));
  assert.equal(code, 1);
  const lines = stderr.trim().split("\n");
  assert.equal(lines.length, 1, stderr);
  assert.match(lines[0], /^temmo-runner: no Postgres on 127\.0\.0\.1:\d+ for the dbos workflow engine: run `temmo postgres up`/);
  assert.doesNotMatch(stderr, /\n\s+at /);
  assert.equal(existsSync(path.join(home, "state", "runner.db")), false, "no durable log is opened");
});

test("the runner with TEMMO_WORKFLOW_ENGINE=sqlite starts without Postgres and keeps runner.db", async () => {
  const home = scratch("temmo-engine-sqlite-run-");
  const port = await closedPort();
  const env = envFor(home, { TEMMO_WORKFLOW_ENGINE: "sqlite", TEMMO_PG_PORT: port });
  const child = spawn(process.execPath, [MAIN], { env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  try {
    const deadline = Date.now() + 15_000;
    while (!stderr.includes("listening on")) {
      if (Date.now() > deadline) throw new Error(`runner did not start: ${stderr}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  } finally {
    child.kill("SIGTERM");
  }
  assert.equal(await exited, 0, stderr);
  assert.equal(existsSync(path.join(home, "state", "runner.db")), true);
  assert.doesNotMatch(stderr, /postgres/i);
});
