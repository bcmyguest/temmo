import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { openDurable } from "../lib/durable.ts";
import { startSession } from "../lib/sessions/launch.ts";
import { MANAGED_ENV } from "../lib/subagent-guard.ts";
import { PERMISSION_MODES } from "../runner/contract.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { FULL_TOOLS_ENV, PATTERN_ROLE_ENV, WORKER_TOOLS, agentToolNames } from "../lib/tool-sets.ts";
import { OPS } from "../lib/surfaces/ops.ts";

const ALL = OPS.filter((op) => op.surfaces.includes("mcp")).map((op) => op.name);
const MANAGED = { TEMMO_MANAGED: "1" };
const REMOVED = ["spawn_agent", "close_agent", "team_status", "team_start", "pattern_list", "pattern_start", "pattern_status", "pattern_advance",
  "thread_listen", "thread_messages", "harness_surface", "interrupt", "propose_sandbox_change", "reply_to_operator", "wait_for_operator",
  "wait_for_answer", "channel_history", "list_sessions", "send_to_peer", "run_in_terminal"];

test("a managed session without a pattern role gets the 14-tool worker set", () => {
  const names = agentToolNames(ALL, MANAGED);
  assert.equal(names.length, 14);
  assert.deepEqual(new Set(names), new Set(WORKER_TOOLS));
  for (const name of REMOVED) assert.ok(!names.includes(name), name);
  for (const name of WORKER_TOOLS) assert.ok(ALL.includes(name), `${name} is not a temmo tool`);
});

test("every pattern role keeps pattern_advance; pm, ceo and lane keep task_* and team_*", () => {
  for (const role of ["pm", "lane", "ceo", "engineer", "senior", "reviewer"]) {
    const names = agentToolNames(ALL, { ...MANAGED, [PATTERN_ROLE_ENV]: role });
    assert.ok(names.includes("pattern_advance"), role);
    assert.ok(names.includes("task_list") && names.includes("task_update"), role);
  }
  for (const role of ["pm", "lane", "ceo"]) {
    const names = agentToolNames(ALL, { ...MANAGED, [PATTERN_ROLE_ENV]: role });
    assert.ok(names.includes("team_status") && names.includes("team_start"), role);
  }
  const engineer = agentToolNames(ALL, { ...MANAGED, [PATTERN_ROLE_ENV]: "engineer" });
  assert.ok(!engineer.includes("team_start") && !engineer.includes("spawn_agent"));
});

test("the factory pm and lane sessions list pattern_advance", async () => {
  const { readFileSync } = await import("node:fs");
  const dot = readFileSync(new URL("../lib/team-templates/factory/team.dot", import.meta.url), "utf8");
  for (const role of ["pm", "lane"]) {
    assert.match(dot, new RegExp(`^\\s*${role} \\[agent=`, "m"), `factory has an agent role ${role}`);
    assert.ok(agentToolNames(ALL, { ...MANAGED, [PATTERN_ROLE_ENV]: role }).includes("pattern_advance"), role);
  }
});

test("the env opt-out restores the full set", () => {
  assert.deepEqual(agentToolNames(ALL, { ...MANAGED, [FULL_TOOLS_ENV]: "1" }), ALL);
  assert.deepEqual(agentToolNames(ALL, { ...MANAGED, [PATTERN_ROLE_ENV]: "engineer", [FULL_TOOLS_ENV]: "1" }), ALL);
});

test("host sessions the operator starts are unchanged", () => {
  assert.deepEqual(agentToolNames(ALL, {}), ALL);
  assert.deepEqual(agentToolNames(ALL, { [PATTERN_ROLE_ENV]: "pm" }), ALL);
  assert.deepEqual(agentToolNames(ALL, { TEMMO_MANAGED: "0" }), ALL);
});

test("trimming keeps the server's own order", () => {
  const names = agentToolNames(ALL, MANAGED);
  assert.deepEqual(names, ALL.filter((name) => names.includes(name)));
});

// A spawn stand-in that records the env, then exits 0 without printing a session id.
function recorder() {
  const seen = [];
  const run = (_file, _args, options) => {
    seen.push(options.env);
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit("exit", 0, null));
    return child;
  };
  return { seen, run };
}

test("startSession hands a managed pattern member its role; an unmanaged start gets none", async (t) => {
  const home = tempDir({ after }, "tool-sets-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, "demo");
  const bin = join(home, "bin");
  mkdirSync(root);
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "claude"), 0o755);
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = { HOME: home, PATH: bin, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_STATE_DIR: join(home, "state") };
  const cfg = { project: "demo", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const member = recorder();
  await startSession(cfg, { harness: "claude", prompt: "hi", env, run: member.run, managed: true, patternRole: "lane", waitMs: 1000, claudePermission: "auto" });
  assert.equal(member.seen[0][PATTERN_ROLE_ENV], "lane");
  assert.ok(agentToolNames(ALL, member.seen[0]).includes("team_start"));
  const operator = recorder();
  await startSession(cfg, { harness: "claude", prompt: "hi", env, run: operator.run, patternRole: "lane", waitMs: 1000, claudePermission: "auto" });
  assert.equal(operator.seen[0][PATTERN_ROLE_ENV], undefined);
  assert.deepEqual(agentToolNames(ALL, operator.seen[0]), ALL);
});

test("the runner hands a managed pattern member its role", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const opened = [];
  const handle = { nativeId: "", async send() { return { runId: "r1" }; }, async steer() {}, async interrupt() {}, async respond() {},
    async setPermissionMode() {}, resumeData: () => ({}), async close() {} };
  const adapter = {
    harness: "codex", capabilities: { steer: false, images: false, resume: "transcript", permissionModes: PERMISSION_MODES },
    async available() { return { ok: true }; },
    async open(options) { opened.push(options.env); handle.nativeId = `ts-${randomUUID()}`; return handle; },
    async resume(record) { handle.nativeId = record.nativeId; return handle; },
    async listModels() { return []; }, async shutdown() {},
  };
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(ctx.db), env: ctx.env,
    startGapMs: 0, watch: false, pumpMs: 0, log: () => {} });
  await runner.boot();
  t.after(() => runner.stop());
  await runner.start({ project: "demo", harness: "codex", prompt: "build it", managed: true, patternRole: "engineer" });
  await runner.start({ project: "demo", harness: "codex", prompt: "hi", patternRole: "engineer" });
  await until(() => opened.length === 2);
  const [member, operator] = opened;
  assert.equal(member[MANAGED_ENV], "1");
  assert.equal(member[PATTERN_ROLE_ENV], "engineer");
  assert.deepEqual(agentToolNames(ALL, member), [...agentToolNames(ALL, { [MANAGED_ENV]: "1" }), "pattern_advance"].sort((a, b) => ALL.indexOf(a) - ALL.indexOf(b)));
  assert.equal(operator[PATTERN_ROLE_ENV], undefined);
});
