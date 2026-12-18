// The factory idle-lane wake: a lane that owns no building task is woken while decided, ready, unowned work waits.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { wakeIdleLanes } from "../lib/factory-stall.ts";
import { tempDir } from "./helpers/tmp.mjs";

const MIN = 60_000;
const T = 45 * MIN;
const NOW = 1_000 * T;

const setup = (t) => ({ project: "demo", stateDir: join(tempDir(t, "temmo-factory-idle-"), "state") });
const store = (list) => ({ list: () => list });
const decided = (id, extra = {}) => ({ id, title: `Task ${id}`, status: "decided", blockers: [], progress: [], ...extra });
const idle = (address) => ({ address, status: "idle", run: null, lastTurnAt: 0, updatedAt: NOW });
const factoryRun = (lanes) => ({ id: "run1", status: "running", definition: { name: "factory" }, instances: { lane: lanes } });

async function tick(cfg, tasks, owned, runs, now = NOW) {
  const sent = [];
  const rebriefed = [];
  const lines = await wakeIdleLanes({
    cfg, tasks, owned, runs, thresholdMs: T, now,
    notify: async (address, text) => { sent.push([address, text]); },
    rebrief: async (address) => { rebriefed.push(address); sent.push([address, "<brief>"]); return `rebriefed ${address}`; },
  });
  return { sent, rebriefed, lines };
}

test("an idle lane with no building task is rebriefed, then woken, when a decided unowned task is ready", async (t) => {
  const cfg = setup(t);
  const tasks = store([decided("a"), decided("b", { owner: "claude#other" }), decided("c", { blockers: ["d"] }), { ...decided("d"), status: "done" }]);
  const { sent, rebriefed, lines } = await tick(cfg, tasks, [idle("claude#lane1")], [factoryRun(["claude#lane1"])]);
  assert.deepEqual(rebriefed, ["claude#lane1"]);
  assert.deepEqual(sent.map(([address, text]) => [address, text === "<brief>" ? text : "notice"]), [["claude#lane1", "<brief>"], ["claude#lane1", "notice"]]);
  assert.equal(sent[1][1], "2 decided task(s) wait with no lane: a, c. Claim the first in priority order that no lane owns (task_update owner=you status=building) and build it.");
  assert.deepEqual(lines, ["stall: rebriefed claude#lane1", "stall: woke idle lane claude#lane1 (run run1): 2 decided task(s) wait"]);
});

test("a woken lane is not woken again within the threshold, and is after it", async (t) => {
  const cfg = setup(t);
  const tasks = store([decided("a")]);
  const args = [[idle("claude#lane1")], [factoryRun(["claude#lane1"])]];
  assert.equal((await tick(cfg, tasks, ...args)).rebriefed.length, 1);
  assert.deepEqual(await tick(cfg, tasks, ...args, NOW + 30 * MIN), { sent: [], rebriefed: [], lines: [] });
  const later = await tick(cfg, tasks, ...args, NOW + T);
  assert.deepEqual(later.rebriefed, ["claude#lane1"]);
  assert.deepEqual(later.lines.at(-1), "stall: woke idle lane claude#lane1 (run run1): 1 decided task(s) wait");
});

test("a lane owning a building task, a busy lane, and an ended lane are not woken", async (t) => {
  const cfg = setup(t);
  const tasks = store([decided("a"), { ...decided("b"), status: "building", owner: "claude#builder" }]);
  const owned = [idle("claude#builder"), { ...idle("claude#busy"), status: "running" }, { ...idle("claude#queued"), run: { id: "q" } }, { ...idle("claude#ended"), status: "ended" }];
  const lanes = ["claude#builder", "claude#busy", "claude#queued", "claude#ended", "claude#missing"];
  assert.deepEqual(await tick(cfg, tasks, owned, [factoryRun(lanes)]), { sent: [], rebriefed: [], lines: [] });
});

test("no ready decided task means no wake", async (t) => {
  const cfg = setup(t);
  const tasks = store([decided("a", { owner: "claude#other" }), decided("b", { blockers: ["c"] }), { ...decided("c"), status: "building", owner: "claude#other" }, { ...decided("d"), status: "open" }]);
  const owned = [idle("claude#lane1")];
  assert.deepEqual(await tick(cfg, tasks, owned, [factoryRun(["claude#lane1"])]), { sent: [], rebriefed: [], lines: [] });
  // A run that is not a running factory run has no lanes to wake.
  const stopped = { ...factoryRun(["claude#lane1"]), status: "done" };
  assert.deepEqual(await tick(cfg, store([decided("a")]), owned, [stopped, { ...factoryRun(["claude#lane1"]), definition: { name: "other" } }]), { sent: [], rebriefed: [], lines: [] });
});

test("a lane whose process exited is rebriefed back up, then woken; without a rebrief it stays down", async (t) => {
  const cfg = setup(t);
  const down = { ...idle("claude#down"), down: { reason: "the claude process exited", at: NOW - T } };
  const { rebriefed, lines } = await tick(cfg, store([decided("a")]), [down], [factoryRun(["claude#down"])]);
  assert.deepEqual(rebriefed, ["claude#down"]);
  assert.deepEqual(lines, ["stall: rebriefed claude#down", "stall: woke idle lane claude#down (run run1): 1 decided task(s) wait"]);
  const sent = [];
  const quiet = await wakeIdleLanes({ cfg: setup(t), tasks: store([decided("a")]), owned: [down], runs: [factoryRun(["claude#down"])], thresholdMs: T, now: NOW, notify: async (address) => { sent.push(address); } });
  assert.deepEqual([quiet, sent], [[], []]);
});
