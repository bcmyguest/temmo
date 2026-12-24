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
import { startInFolder } from "./helpers/start-place.mjs";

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
  startInFolder(home);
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
  const seen = { logs: [], saved: [], closed: [], cancelled: [], sent: [], advanced: [] };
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
    advance: async (request) => { seen.advanced.push(request); return {}; },
    cancel: async (id) => { seen.cancelled.push(id); },
    send: async (address, options) => { seen.sent.push({ address, text: options.text, dedupe: options.dedupe }); return { status: "queued" }; },
    landRun,
  };
  return { seams, seen };
}

// Rewrites fields of a run file, as the runner's own writes would; the reaper and check wakes read them.
function runFileOf(cfg, id) {
  return path.join(cfg.stateDir, "runner", "pattern-runs", cfg.project, `${id}.json`);
}

function setRun(cfg, id, patch) {
  const file = runFileOf(cfg, id);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...patch }));
}

async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// Marks a run as runner-owned, as the runner's own start does, so the reaper and the check wakes see it.
function markRunner(cfg, id) {
  setRun(cfg, id, { runner: true });
}

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const failed = (job, name = "test") => ({ __typename: "CheckRun", name, workflowName: "tests", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: `https://github.com/o/r/actions/runs/77/job/${job}` });
const passed = { __typename: "CheckRun", name: "lint", workflowName: "tests", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/o/r/actions/runs/77/job/1" };

// A fake gh: pr list answers with state.prs; the jobs API and run view answer for any job id.
function fakeGh(state) {
  const run = async (file, argv) => {
    const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
    if (file !== "gh") return { status: 1, stdout: "", stderr: "not faked" };
    if (argv[0] === "pr" && argv[1] === "list") return ok(JSON.stringify(state.prs));
    if (argv[0] === "api") return ok("Run tests");
    if (argv[0] === "run" && argv[1] === "view") return ok(["setup ok", ...Array.from({ length: 40 }, (_, i) => `line ${i}`), "not ok 3 - wakes the role"].join("\n"));
    return { status: 1, stdout: "", stderr: "unexpected gh call" };
  };
  return { run };
}

test("failover moves a live role to the next model and records the replacement on the session", async (t) => {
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
  assert.match(seen.logs.join("\n"), new RegExp(`replaced by ${s.replacedBy} \\(claude:claude-opus-5-5\\)`));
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
  assert.match(late[0].reason, new RegExp(`role pm session gone since .* \\(${replaced}\\)`));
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

test("failing checks on a run's team PR wake its live role once per failing set, at most twice per head SHA", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  markRunner(cfg, started.id);
  const s = { cfg, record: { project: "demo", patternRun: started.id, address: started.session, status: "idle" } };
  const sessions = new Map([[started.session, s]]);
  const state = { prs: [] };
  const { seams, seen } = seamsFor(cfg, env, { start: first.start, sessions, landRun: fakeGh(state).run });
  const member = createPatternMember(seams);
  const pr = (sha, rollup, extra = {}) => ({ number: 42, headRefName: `team/${started.id}`, headRefOid: sha, isDraft: false, statusCheckRollup: rollup, ...extra });

  state.prs = [pr(SHA_A, [passed]), { ...pr(SHA_A, [failed(9)]), number: 7, headRefName: "team/other" }];
  assert.deepEqual(await member.wakeOnFailedChecks(), [], "green checks and another run's PR wake no one");

  state.prs = [pr(SHA_A, [passed, failed(101)])];
  const woke = await member.wakeOnFailedChecks();
  assert.deepEqual(woke.map(({ address, pr: number, sha, count }) => [address, number, sha, count]), [[started.session, 42, SHA_A, 1]]);
  assert.equal(seen.sent.length, 1);
  assert.equal(seen.sent[0].address, started.session);
  assert.equal(seen.sent[0].dedupe, `checks:${started.id}:${SHA_A}:1`);
  assert.match(seen.sent[0].text, /checks failed on PR #42 \(team\/.*\) at aaaaaaaaaaaa \(wake 1 of 2 for this head\)/);
  assert.match(seen.sent[0].text, /failing step: Run tests/);
  assert.match(seen.sent[0].text, /not ok 3 - wakes the role/);
  assert.doesNotMatch(seen.sent[0].text, /lint/, "a passing check is not reported");
  assert.deepEqual(s.record.patternCheckWake, { run: started.id, sha: SHA_A, count: 1, seen: "https://github.com/o/r/actions/runs/77/job/101" });

  assert.deepEqual(await member.wakeOnFailedChecks(), [], "the same failure on the same head wakes once");
  state.prs = [pr(SHA_A, [failed(102)])];
  assert.equal((await member.wakeOnFailedChecks())[0]?.count, 2, "a rerun that fails again wakes again");
  state.prs = [pr(SHA_A, [failed(103)])];
  assert.deepEqual(await member.wakeOnFailedChecks(), [], "two wakes per head at most");
  state.prs = [pr(SHA_B, [failed(104)])];
  assert.equal((await member.wakeOnFailedChecks())[0]?.count, 1, "a new head starts the count over");
  assert.equal(seen.sent.length, 3);
});

test("reportCalls advances a parent on its call role's done or failed child, and settles the parent when the advance is refused", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const parent = await startRun(cfg, "duo", "parent", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const child = await startRun(cfg, "duo", "child", env, { start: first.start, models: MODELS, now: () => 1_000_000 + 60_000 * 60 });
  const address = `run:${child.id}`;
  setRun(cfg, parent.id, { instances: { pm: [address] }, sessions: { pm: address } });
  setRun(cfg, child.id, { status: "done", handoffs: [{ note: "all green" }] });
  const { seams, seen } = seamsFor(cfg, env, { start: first.start });
  const member = createPatternMember(seams);

  const done = await member.reportCalls("demo", runStatus(cfg, parent.id));
  assert.deepEqual(done, [{ project: "demo", run: parent.id, action: "call", address, event: "done" }]);
  assert.deepEqual(seen.advanced, [{ project: "demo", id: parent.id, event: "done", note: "all green", caller: address }]);

  setRun(cfg, child.id, { status: "failed", error: "boom" });
  const failedAck = await member.reportCalls("demo", runStatus(cfg, parent.id));
  assert.equal(failedAck[0].event, "failed");
  assert.equal(seen.advanced.at(-1).event, "failed");
  assert.equal(seen.advanced.at(-1).note, "boom");

  const refusing = createPatternMember({ ...seams, advance: async () => { throw new Error("no such event"); } });
  const settled = await refusing.reportCalls("demo", runStatus(cfg, parent.id));
  assert.deepEqual(settled, [{ project: "demo", run: parent.id, action: "fail", reason: `call role pm got "failed" from ${address} and could not advance: no such event` }]);
  assert.equal(runStatus(cfg, parent.id).status, "failed");
  assert.deepEqual(seen.cancelled, [patternWorkflowId(parent.id)]);
});

test("the reaper settles a child run whose parent run has ended, and endedParent names the parent's status", async (t) => {
  const { env, cfg } = await fixture(t);
  const first = fakeStart();
  const parent = await startRun(cfg, "duo", "parent", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const child = await startRun(cfg, "duo", "child", env, { start: first.start, models: MODELS, now: () => 1_000_000 + 60_000 * 60 });
  markRunner(cfg, child.id);
  setRun(cfg, child.id, { parent: { run: parent.id, role: "pm", index: 0 } });
  const { seams } = seamsFor(cfg, env, { start: first.start });
  const member = createPatternMember(seams);
  assert.equal(member.endedParent("demo", runStatus(cfg, child.id)), null, "a running parent has no end");
  setRun(cfg, parent.id, { status: "done" });
  assert.equal(member.endedParent("demo", runStatus(cfg, child.id)), `parent run ${parent.id} is done`);
  const acted = await member.reapPatternRuns();
  assert.deepEqual(acted.map((item) => [item.run, item.action, item.reason]), [[child.id, "fail", `parent run ${parent.id} is done`]]);
  assert.equal(runStatus(cfg, child.id).status, "failed");
});

test("startAndWait waits for a queued start: a started slot answers, a failed one throws with its status", async (t) => {
  const { env, cfg } = await fixture(t);
  const member = (overrides) => createPatternMember({ ...seamsFor(cfg, env, { start: async () => ({}) }).seams, ...overrides });
  const queued = async () => ({ status: "queued", queueId: "q1" });

  const started = member({ start: queued, awaitQueued: async (id) => ({ status: "started", session: `pm#${id}` }) });
  assert.deepEqual(await started.startAndWait({ project: "demo" }, "run1"), { status: "started", session: "pm#q1" });

  const full = member({ start: queued, awaitQueued: async () => ({ status: "failed", detail: "no slot", code: 409 }) });
  await assert.rejects(full.startAndWait({ project: "demo" }, "run1"), (error) => error.message === "no slot" && error.status === 409);

  const silent = member({ start: queued, awaitQueued: async () => ({ status: "failed" }) });
  await assert.rejects(silent.startAndWait({ project: "demo" }, "run1"), (error) => error.message === "queued start q1 ended without a session" && error.status === 502);

  const direct = member({ start: async () => ({ status: "failed", detail: "x" }) });
  assert.deepEqual(await direct.startAndWait({ project: "demo" }, "run1"), { status: "failed", detail: "x" });
});
