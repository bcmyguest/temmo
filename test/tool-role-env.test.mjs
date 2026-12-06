// The pattern role and the full-tools switch reach each sandboxed harness's MCP server, and each managed Codex role gets its own app-server.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import codexAdapter, { APP_SERVER_ARGS } from "../runner/adapters/codex.ts";
import { claudeSandboxEnv, codexSandboxEnv } from "../runner/adapters/cli-sandbox.ts";
import { piSandboxEnv } from "../runner/adapters/pi-sandbox.ts";
import { permissionSettings } from "../runner/contract.ts";
import { FULL_TOOLS_ENV, PATTERN_ROLE_ENV } from "../lib/tool-sets.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const FAKE_CODEX = join(HERE, "helpers", "fake-codex-app-server.mjs");
const CURSOR = join(HERE, "helpers", "fake-cursor-agent.mjs");
const OPENSHELL = join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(CURSOR, 0o755);
chmodSync(OPENSHELL, 0o755);

const ROLE_ENV = { [PATTERN_ROLE_ENV]: "pm", [FULL_TOOLS_ENV]: "1" };
const SESSION = { PATH: "/usr/bin", TEMMO_MANAGED: "1", TEMMO_PARENT: "claude#1", ...ROLE_ENV };

test("Claude, Codex and pi sandbox envs keep the pattern role and the full-tools switch", () => {
  const sdk = { ...SESSION, CLAUDE_CODE_ENTRYPOINT: "sdk-ts" };
  for (const env of [
    claudeSandboxEnv(sdk),
    codexSandboxEnv(true, sdk),
    piSandboxEnv(sdk, { approvals: "TEMMO_PI_APPROVALS", managed: true }),
  ]) {
    assert.equal(env[PATTERN_ROLE_ENV], "pm");
    assert.equal(env[FULL_TOOLS_ENV], "1");
  }
});

test("a session env without the role or the switch adds neither", () => {
  assert.equal(codexSandboxEnv(true, { TEMMO_MANAGED: "1" })[PATTERN_ROLE_ENV], undefined);
  assert.equal(claudeSandboxEnv({ TEMMO_MANAGED: "1" })[FULL_TOOLS_ENV], undefined);
  assert.equal(piSandboxEnv({}, { approvals: "X", managed: false })[PATTERN_ROLE_ENV], undefined);
});

const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

test("two managed Codex roles each start their own app-server with their own role", async () => {
  const logFile = join(tempDir({ after }, "tool-role-codex-"), "fake.log");
  const adapter = codexAdapter({ command: { file: process.execPath, args: [FAKE_CODEX, ...APP_SERVER_ARGS], version: [FAKE_CODEX, "--version"] } });
  const ctx = { emit() {}, log() {}, signal: new AbortController().signal };
  const open = (role) => adapter.open({
    project: "p", cwd: "/tmp", place: "folder", permissionMode: "auto", permission: permissionSettings("codex", "auto", "folder").settings, managed: true,
    env: { PATH: process.env.PATH, FAKE_CODEX_LOG: logFile, TEMMO_MANAGED: "1", [PATTERN_ROLE_ENV]: role },
  }, ctx);
  try {
    await open("pm");
    await open("engineer");
    const starts = lines(logFile).filter((e) => e.kind === "start");
    assert.deepEqual(starts.map((s) => s.role).sort(), ["engineer", "pm"]);
  } finally {
    await adapter.shutdown();
  }
});

const execEnvs = (log) => lines(log).filter((a) => Array.isArray(a) && a[0] === "sandbox" && a[1] === "exec" && a.includes("cursor-agent"))
  .map((a) => a.flatMap((v, i) => (a[i - 1] === "--env" ? [v] : [])));

test("a managed Cursor sandbox child gets the pattern role and the full-tools switch in its exec env", async () => {
  const home = tempDir({ after }, "tool-role-cursor-");
  const root = join(home, "repo");
  const version = join(home, "cursor-agent", "versions", "2026.11.22-fake");
  for (const dir of [root, version]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, "host.txt"), "host\n");
  writeFileSync(join(version, "cursor-agent"), "#!/bin/sh\nexit 0\n");
  const log = join(home, "openshell.log");
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_CURSOR_BIN: CURSOR, TEMMO_OPENSHELL_BIN: OPENSHELL, TEMMO_CURSOR_TREE: version,
    FAKE_CURSOR_LOG: join(home, "cursor.log"), FAKE_OPENSHELL_LOG: log, FAKE_OPENSHELL_STATE: join(home, "openshell.json"), FAKE_SANDBOX_CURSOR_BIN: CURSOR,
  };
  const adapter = cursorAdapter({ env });
  const ctx = { emit() {}, log() {}, signal: new AbortController().signal };
  const handle = await adapter.open({
    project: "demo", cwd: root, place: "openshell", permissionMode: "full-access", permission: { force: true }, managed: true,
    env: { ...env, ...ROLE_ENV },
  }, ctx);
  try {
    const [first] = execEnvs(log);
    assert.ok(first.includes(`${PATTERN_ROLE_ENV}=pm`), JSON.stringify(first));
    assert.ok(first.includes(`${FULL_TOOLS_ENV}=1`), JSON.stringify(first));
  } finally {
    await handle.close?.();
  }
});
