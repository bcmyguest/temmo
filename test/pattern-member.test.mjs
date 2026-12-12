// The pattern member glue (failover, nudge, the operator wait, the reaper, check wakes) runs on injected seams, without a
// runner: each test drives lib/pattern-member.ts over a real run file and fake start, close, cancel and send.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { patternWorkflowId } from "../lib/pattern-workflow.ts";
import { createPatternMember } from "../lib/pattern-member.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HOUR = 3_600_000;
const MODELS = { claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-6.2-sol"], cursor: ["auto", "deepseek-v41-flash-1017-high"] };
const TEAM = `digraph "duo" {
  pm [agent="cursor:auto", prompt="Plan.", fallback="claude:claude-opus-5-5"];
  engineer [agent="claude:claude-haiku-5-5", prompt="Build."];
  pm -> engineer [on="go", required=true];
  engineer -> done [on="built", required=true];
}`;

async function fixture(t, fallbacks = []) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-pattern-member-");
  const root = path.join(home, "repo");
  mkdirSync(path.join(root, ".temmo", "teams", "duo"), { recursive: true });
  writeFileSync(path.join(root, ".temmo", "teams", "duo", "team.dot"), TEAM);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex,cursor" }]));
  writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks }));
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex,cursor", TEMMO_PROJECT: "demo" }), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  return { env, cfg: loadConfig(env) };
}

// A start that refuses the harnesses in `down` and hands out numbered sessions otherwise.
function fakeStart(down = []) {
  const calls = [];
  const start = async (_cfg, options) => {
    calls.push(options);
    if (down.includes(options.harness)) return { status: "failed", detail: `${options.harness} is offline` };
    return { status: "started", session: `${options.harness}#${calls.length.toString(16).padStart(16, "0")}` };
  };
  return { calls, start };
}

// The member's seams over one project: every effect lands in `seen`, so a test reads what the glue did.
function seamsFor(cfg, env, { start, now = Date.now, sessions = new Map(), landRun = async () => ({ status: 0, stdout: "[]", stderr: "" }) }) {
  const seen = { logs: [], saved: [], closed: [], cancelled: [], sent: [] };
  const seams = {
    env,
    now,
    log: (line) => seen.logs.push(line),
    save: (s) => seen.saved.push(s.record.address),
    start: (options, patternRun) => start(null, { ...options, patternRun }),
    awaitQueued: async () => ({ status: "failed", detail: "no queue in this test" }),
    configs: new Map([[cfg.project, cfg]]),
    patternConfig: () => ({ ...cfg, peer: "operator", session: "" }),
    sessions,
    close: async (address) => { seen.closed.push(address); },
    advance: async () => ({}),
    cancel: async (id) => { seen.cancelled.push(id); },
    send: async (address, options) => { seen.sent.push([address, options.dedupe]); return { status: "queued" }; },
    landRun,
  };
  return { seams, seen };
}

// Marks a run as runner-owned, as the runner's own start does, so the reaper and the check wakes see it.
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function markRunner(cfg, id) {
  const file = path.join(cfg.stateDir, "runner", "pattern-runs", cfg.project, `${id}.json`);
  const run = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...run, runner: true }));
}

test("failoverMember moves a live role to the next model and records the replacement on the session", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const { seams, seen } = seamsFor(cfg, env, { start: first.start });
  const member = createPatternMember(seams);
  const s = { cfg, record: { project: "demo", patternRun: started.id, address: started.session } };
  assert.equal(started.status, "running");
  assert.equal(await member.failoverMember(s, "turn failed: agent not found"), true);
  assert.match(s.replacedBy, /^claude#/);
  assert.equal(runStatus(cfg, started.id).instances.pm[0], s.replacedBy);
  assert.match(seen.logs.join("\n"), new RegExp(`replaced by ${s.replacedBy.replace("#", "#")} \\(claude:claude-opus-5-5\\)`));
});

test("failoverMember with the chain spent fails the run, cancels its workflow and closes its sessions", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const sessions = new Map();
  const { seams, seen } = seamsFor(cfg, env, { start: first.start, sessions });
  const member = createPatternMember(seams);
  const s = { cfg, record: { project: "demo", patternRun: started.id, address: started.session } };
  assert.equal(await member.failoverMember(s, "turn failed: agent not found"), true);
  const replaced = s.replacedBy;
  sessions.set(replaced, { record: { address: replaced, status: "running" } });
  s.record.address = replaced;
  assert.equal(await member.failoverMember(s, "usage limit"), true);
  assert.equal(runStatus(cfg, started.id).status, "failed");
  assert.deepEqual(seen.cancelled, [patternWorkflowId(started.id)]);
  // failoverMember does not await the run's teardown, so the sessions close a few ticks later.
  await until(() => seen.closed.includes(replaced), `${replaced} closed`);
});

test("a turn with no handoff is nudged until the nudges are spent, then its role fails over", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const { seams, seen } = seamsFor(cfg, env, { start: first.start });
  const member = createPatternMember(seams);
  const s = { cfg, record: { project: "demo", patternRun: started.id, address: started.session } };
  const turn = (done) => member.nudgeMember(s, done, { messageIds: [] });
  const one = { outcome: "success" };
  await turn(one);
  assert.match(one.nudge, /PATTERN_ADVANCE/);
  assert.equal(s.record.patternNudge.count, 1);
  const two = { outcome: "success" };
  await turn(two);
  assert.equal(s.record.patternNudge.count, 2);
  assert.ok(two.nudge);
  const spent = { outcome: "success" };
  await turn(spent);
  assert.equal(spent.nudge, undefined);
  assert.equal(spent.replaced, true);
  assert.equal(s.record.patternNudge, undefined);
  assert.match(s.replacedBy, /^claude#/);
  assert.ok(seen.saved.length >= 3);
});

test("a turn that leaves an open approval for the operator is neither nudged nor failed over", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const { seams } = seamsFor(cfg, env, { start: first.start });
  const member = createPatternMember(seams);
  const s = { cfg, record: { project: "demo", patternRun: started.id, address: started.session, approvals: [{ id: "a1" }] } };
  const done = { outcome: "success" };
  assert.equal(await member.waitsOnOperator(s), true);
  await member.nudgeMember(s, done, { messageIds: [] });
  assert.equal(done.nudge, undefined);
  assert.equal(done.replaced, undefined);
  assert.equal(s.record.patternNudge, undefined);
});

test("the reaper fails over a role whose session is gone past the offline limit, then settles the run past the idle limit", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const t0 = Date.parse("2026-12-04T00:00:00Z");
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => t0 });
  markRunner(cfg, started.id);
  let clock = t0 + 11 * 60_000;
  const { seams, seen } = seamsFor(cfg, env, { start: first.start, now: () => clock });
  const member = createPatternMember(seams);
  const early = await member.reapPatternRuns();
  assert.deepEqual(early.map((item) => [item.action, item.address]), [["failover", started.session]]);
  const replaced = runStatus(cfg, started.id).instances.pm[0];
  assert.notEqual(replaced, started.session);
  clock = Date.now() + 7 * HOUR;
  const late = await member.reapPatternRuns();
  assert.equal(late.length, 1);
  assert.equal(late[0].action, "fail");
  assert.match(late[0].reason, new RegExp(`role pm session gone since .* \\(${replaced.replace("#", "#")}\\)`));
  assert.equal(runStatus(cfg, started.id).status, "failed");
  assert.deepEqual(seen.cancelled, [patternWorkflowId(started.id)]);
});

test("the check wakes stay quiet when the run has no team PR yet", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  markRunner(cfg, started.id);
  const { seams, seen } = seamsFor(cfg, env, { start: first.start });
  const member = createPatternMember(seams);
  assert.deepEqual(await member.wakeOnFailedChecks(), []);
  assert.deepEqual(seen.sent, []);
});
