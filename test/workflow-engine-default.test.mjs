// ADR 0006 and docs/configuration.md: the runner opens DBOS unless TEMMO_WORKFLOW_ENGINE or defaults.json names sqlite.
// The resolver tests need no Postgres; the boot test runs the runner with Postgres down and expects one plain line.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { resolveWorkflowEngine } from "../lib/workflows.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("an unconfigured runner resolves its workflow engine to dbos", () => {
  assert.equal(resolveWorkflowEngine({}, undefined), "dbos");
  assert.equal(resolveWorkflowEngine({}, {}), "dbos");
});

test("defaults.json workflowEngine is used when the env names no engine", () => {
  assert.equal(resolveWorkflowEngine({}, { workflowEngine: "sqlite" }), "sqlite");
  assert.equal(resolveWorkflowEngine({}, { workflowEngine: "dbos" }), "dbos");
});

test("TEMMO_WORKFLOW_ENGINE beats defaults.json", () => {
  assert.equal(resolveWorkflowEngine({ TEMMO_WORKFLOW_ENGINE: "sqlite" }, { workflowEngine: "dbos" }), "sqlite");
  assert.equal(resolveWorkflowEngine({ TEMMO_WORKFLOW_ENGINE: "dbos" }, { workflowEngine: "sqlite" }), "dbos");
});

test("with no engine configured and Postgres down, the runner exits 1 with one plain line naming temmo postgres up", async (t) => {
  const dir = tempDir(t, "engine-default-");
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  const adapters = path.join(dir, "adapters");
  mkdirSync(adapters, { recursive: true });
  // A port nothing listens on: bind, read the port, close.
  const port = await new Promise((resolve) => {
    const srv = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = srv.address();
      srv.close(() => resolve(p));
    });
  });
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    TMPDIR: dir,
    TEMMO_STATE_DIR: path.join(dir, "state"),
    TEMMO_RUNNER_DB: path.join(dir, "runner.db"),
    TEMMO_RUNNER_SOCKET: path.join(dir, "runner.sock"),
    TEMMO_RUNNER_ADAPTER_DIR: adapters,
    TEMMO_RUNNER_HARNESSES: "none",
    TEMMO_AUTO_DEPLOY: "0",
    TEMMO_PG_HOST: "127.0.0.1",
    TEMMO_PG_PORT: String(port),
  };
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), "[]");
  const child = spawn(process.execPath, [path.join(ROOT, "runner", "main.mjs")], { env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
  const [code] = await once(child, "exit");
  clearTimeout(timer);
  assert.equal(code, 1, stderr);
  assert.match(stderr, /temmo postgres up/, stderr);
  assert.doesNotMatch(stderr, /\n\s+at /, "the failure must be one plain line, not a stack trace");
});

test("every other test that starts runner/main.mjs names its workflow engine, so none reaches a live Postgres", () => {
  const dir = path.join(ROOT, "test");
  const self = path.basename(fileURLToPath(import.meta.url));
  const unpinned = readdirSync(dir)
    .filter((name) => name.endsWith(".mjs") && name !== self)
    .filter((name) => {
      const text = readFileSync(path.join(dir, name), "utf8");
      return /"runner",\s*"main\.mjs"/.test(text) && !/TEMMO_WORKFLOW_ENGINE/.test(text);
    });
  assert.deepEqual(unpinned, [], "set TEMMO_WORKFLOW_ENGINE (sqlite) in the runner's env");
});
