// What a factory role that obeys the open PR cap may rely on: waiting costs it neither its role nor the run, the end of the hold reaches it, and a fork's PR never counts.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getPattern } from "../lib/catalog/patterns.ts";
import { listPrs } from "../lib/factory-board.ts";
import { assertPrCap, PR_CAP_FRESH_MS, prCapEnd, prCapHeld, savePrCap, tellPrCap } from "../lib/factory-pr-cap.ts";
import { wakeIdleLanes } from "../lib/factory-stall.ts";
import { createPatternMember } from "../lib/pattern-member.ts";
import { definitionOf, runStatus } from "../lib/pattern-runs.ts";
import { patternTick } from "../lib/pattern-tick.ts";
import { ownedFile } from "../lib/sessions/registry.ts";
import { addTask, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-25T00:00:00Z");
const LANE = "claude#aaaaaaaaaaaaaaaa";
const PM = "claude#cccccccccccccccc";
const ENGINEER = "claude#dddddddddddddddd";
const prs = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ number: i + 1, state: "OPEN", headRefName: `team/run${i + 1}`, ...extra }));

function setup(t, { role = "lane", building = false } = {}) {
  const home = tempDir(t, "temmo-cap-wait-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "xstate"), TEMMO_STATE_DIR: join(home, "state") };
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [], enabled: true };
  const runs = join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(runs, { recursive: true });
  const address = role === "pm" ? PM : LANE;
  const run = {
    id: "fac0001", runner: true, pattern: "factory", status: "running", task: "x", startedAt: T0, definition: definitionOf(getPattern(cfg, "factory", env)), active: role,
    live: [{ role, index: 0 }], instances: { pm: [PM], lane: [LANE], feature: ["run:feat001"] }, sessions: { pm: PM, lane: LANE }, handoffs: [], notes: [], visits: {}, arrivals: {},
  };
  writeFileSync(join(runs, "fac0001.json"), JSON.stringify(run));
  writeFileSync(join(runs, "feat001.json"), JSON.stringify({ id: "feat001", pattern: "feature", status: "running", startedAt: T0, definition: { name: "feature", roles: [], handoffs: [] }, instances: { engineer: [ENGINEER] } }));
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "mine", title: "mine", status: building ? "building" : "done" }, 1);
  doc.tasks[0].owner = address;
  writeStore(taskStoreFile("demo", env), doc);
  const clock = { now: T0 };
  const save = (list) => savePrCap(cfg, { prs: list, tasks: [], cap: 5, runOf: () => undefined, now: clock.now });
  const member = createPatternMember({
    env, now: () => clock.now, log() {}, save() {}, configs: new Map([["demo", cfg]]), patternConfig: () => cfg, sessions: new Map(),
    start: async () => ({ status: "failed", detail: "no start in this test" }), awaitQueued: async () => ({}), close: async () => ({}),
    advance: async () => ({}), cancel: async () => ({}), send: async () => ({}), landRun: async () => ({ status: 1, stdout: "", stderr: "" }),
  });
  const s = { cfg: { ...cfg, peer: "claude", session: address.split("#")[1] }, record: { address, project: "demo", patternRun: "fac0001" } };
  const turn = async () => { const done = { outcome: "success" }; await member.nudgeMember(s, done, { messageIds: [] }); return done; };
  return { env, cfg, run, address, clock, save, member, turn, s };
}

for (const role of ["lane", "pm"]) test(`a ${role} that waits at the cap is not nudged, and is again once the cap lifts`, async (t) => {
  const { clock, save, turn, s, cfg, run } = setup(t, { role });
  save(prs(5));
  await tellPrCap(cfg, { pms: [{ run, pm: PM }], notify: async () => {}, wake: true });
  for (let i = 0; i < 4; i += 1) assert.deepEqual(await turn(), { outcome: "success" });
  assert.equal(s.record.patternNudge, undefined);
  assert.equal(runStatus(cfg, "fac0001").status, "running");
  clock.now += 60_000;
  save(prs(4));
  assert.match((await turn()).nudge, /without a handoff/);
});

test("a PM the tick has not told of the hold is nudged, since it would not hear of the lift either", async (t) => {
  const { save, turn } = setup(t, { role: "pm" });
  save(prs(5));
  assert.match((await turn()).nudge, /without a handoff/);
});

test("a lane with a task to build is nudged at the cap", async (t) => {
  const { save, turn } = setup(t, { building: true });
  save(prs(5));
  assert.match((await turn()).nudge, /without a handoff/);
});

test("the reaper counts a waiting role's idle time from the end of the hold", async (t) => {
  const { env, cfg, address, clock, save, member } = setup(t);
  const label = address.split("#")[1];
  const owned = ownedFile(cfg, label);
  mkdirSync(join(owned, ".."), { recursive: true });
  writeFileSync(owned, JSON.stringify({ v: 1, label, address, project: "demo", status: "idle", lastTurnAt: T0, updatedAt: T0 }));
  save(prs(5));
  clock.now = T0 + 8 * HOUR;
  save(prs(5));
  assert.deepEqual(await member.reapPatternRuns(), [], "held");
  const line = await patternTick({ cfg, pattern: "factory", task: "x", runner: {}, env, now: clock.now });
  assert.match(line, /running since/, "the tick does not call a waiting run stuck");
  save(prs(4));
  assert.deepEqual(await member.reapPatternRuns(), [], "just lifted");
  clock.now += 7 * HOUR;
  assert.deepEqual((await member.reapPatternRuns()).map((item) => item.action), ["fail"]);
});

test("a hold ends when it lifts or when its list goes stale", (t) => {
  const { cfg, clock, save } = setup(t);
  assert.equal(prCapEnd(cfg, clock.now), undefined);
  save(prs(5));
  assert.equal(prCapEnd(cfg, T0 + 1), T0 + 1);
  assert.equal(prCapEnd(cfg, T0 + 9 * HOUR), T0 + PR_CAP_FRESH_MS);
  clock.now += HOUR / 2;
  save(prs(4));
  save(prs(3));
  assert.equal(prCapEnd(cfg, T0 + 9 * HOUR), clock.now);
});

test("a lane still live from a hold that ended with no task ready is told once to send round over", async (t) => {
  const { cfg, run } = setup(t);
  const sent = [];
  const wake = (options) => wakeIdleLanes({ cfg, tasks: { list: () => [] }, runs: [{ ...run, startedAt: T0 }], notify: async (to, text) => { sent.push([to, text]); }, thresholdMs: HOUR, capEnd: T0 + HOUR, now: T0 + 2 * HOUR, owned: [{ address: LANE, status: "idle", lastTurnAt: T0 }], ...options });
  await wake({ capEnd: undefined });
  await wake({ runs: [{ ...run, live: [{ role: "pm", index: 0 }] }] });
  await wake({ runs: [{ ...run, startedAt: T0 + HOUR + 1 }] });
  await wake({ tasks: { list: () => [{ id: "q", status: "blocked", owner: LANE, question: { by: LANE, text: "which?" } }] } });
  await wake({ owned: [{ address: LANE, status: "idle", lastTurnAt: T0, approvals: [{ id: "a1" }] }] });
  assert.deepEqual(sent, []);
  // The turn that was refused ended after the lift, as a turn started by a message can.
  await wake({ owned: [{ address: LANE, status: "idle", lastTurnAt: T0 + HOUR + 1 }] });
  await wake({ now: T0 + 5 * HOUR });
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], LANE);
  assert.match(sent[0][1], /if there is none, send round over/);
});

test("the refusal tells a lane to wait and a feature run's role to hand back", (t) => {
  const { cfg, clock, save } = setup(t);
  save(prs(5));
  const claim = (address) => () => assertPrCap({ ...cfg, peer: "claude", session: address.split("#")[1] }, { id: "new", status: "decided" }, "new", { status: "building" }, clock.now);
  assert.throws(claim(LANE), /end your turn without a handoff; the factory tick wakes you/);
  assert.throws(claim(ENGINEER), (error) => /send "idle"/.test(error.message) && !/without a handoff/.test(error.message));
});

test("team/* PRs from forks do not hold the cap, and the PR list asks gh for the field", async (t) => {
  const { cfg, clock, save } = setup(t);
  const all = [...prs(4, { isCrossRepository: false }), ...prs(9, { isCrossRepository: true }).slice(4)];
  // As gh does: a field that is not asked for is not returned.
  const listed = await listPrs(".", async (_file, argv) => {
    const fields = argv[argv.indexOf("--json") + 1].split(",");
    return { status: 0, stdout: JSON.stringify(all.map((pr) => Object.fromEntries(Object.entries(pr).filter(([key]) => fields.includes(key))))), stderr: "" };
  });
  save(listed);
  assert.equal(prCapHeld(cfg, clock.now), undefined);
  save([...listed, { number: 20, state: "OPEN", headRefName: "team/own", isCrossRepository: false }]);
  assert.deepEqual(prCapHeld(cfg, clock.now).waiting.map((pr) => pr.number), [1, 2, 3, 4, 20]);
});
