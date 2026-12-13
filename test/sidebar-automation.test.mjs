import assert from "node:assert/strict";
import { test } from "node:test";
import { sidebarSections, threadGroups } from "../web/lib/thread-groups.ts";

const NOW = 1_800_000_000_000;

// Operator threads, one waiting; two runs, run_a with a waiting member and run_b working.
const agents = [
  { id: "claude#0000000000000001", peer: "claude", online: true, lastActivityAt: NOW - 600_000 },
  { id: "claude#0000000000000002", peer: "claude", pending: [{ id: "q1", blocking: true, expiresAt: NOW + 60_000 }] },
  { id: "claude#00000000000000a1", peer: "claude", online: true, lastActivityAt: NOW - 1000 },
  { id: "claude#00000000000000a2", peer: "claude", pending: [{ id: "q2", blocking: true, expiresAt: NOW + 60_000 }] },
  { id: "codex#00000000000000b1", peer: "codex", openCallAt: NOW - 60_000 },
];
const threads = [
  { id: "th_mine_active", sessions: ["claude#0000000000000001"], updatedAt: NOW - 10 },
  { id: "th_mine_waiting", sessions: ["claude#0000000000000002"], updatedAt: NOW - 20 },
  { id: "th_mine_settled", status: "settled", updatedAt: NOW - 30 },
  { id: "th_run_a", title: "run mxrunaaaaaaaaa", patternRun: "mxrunaaaaaaaaa", sessions: ["claude#00000000000000a1", "claude#00000000000000a2"], updatedAt: NOW - 50 },
  { id: "th_run_b", title: "Build the factory lane", patternRun: "mxrunbbbbbbbbb", sessions: ["codex#00000000000000b1"], updatedAt: NOW - 5 },
];
const runs = [{ id: "mxrunaaaaaaaaa", pattern: "feature", status: "running" }, { id: "mxrunbbbbbbbbb", pattern: "factory", status: "running" }];

test("operator threads stay in My threads groups and each run is one Automation row", () => {
  const { mine, automation } = sidebarSections(threads, agents, NOW, [], runs);
  const ids = Object.fromEntries(Object.entries(mine).map(([id, rows]) => [id, rows.map(row => row.id)]));
  assert.deepEqual(ids, { waiting: ["th_mine_waiting"], pinned: [], working: [], active: ["th_mine_active"], settled: ["th_mine_settled"], snoozed: [], archived: [] });
  assert.deepEqual(automation.map(run => run.id), ["mxrunaaaaaaaaa", "mxrunbbbbbbbbb"], "the run that waits on the operator comes first");
  assert.deepEqual(automation.map(run => run.name), ["feature", "Build the factory lane"], "a thread title names the run before the pattern");
  assert.deepEqual(automation.map(run => run.state), ["running", "running"]);
  assert.deepEqual(automation[0].agents.map(agent => agent.id), ["claude#00000000000000a1", "claude#00000000000000a2"], "expanding the row lists its members");
});

test("a run shows Needs you when any member waits, and not otherwise", () => {
  const { automation } = sidebarSections(threads, agents, NOW, [], runs);
  assert.equal(automation.find(run => run.id === "mxrunaaaaaaaaa")?.waiting, true);
  assert.equal(automation.find(run => run.id === "mxrunbbbbbbbbb")?.waiting, false);
});

test("the split keeps the same number of threads that need the operator", () => {
  const before = threadGroups(threads, agents, NOW).waiting.length;
  const { mine, automation } = sidebarSections(threads, agents, NOW, [], runs);
  const after = mine.waiting.length + automation.flatMap(run => run.threads).filter(row => row.shown === "waiting").length;
  assert.equal(after, before);
  assert.equal(before, 2);
});

test("a run missing from the recent runs list falls back to its thread title and shown status", () => {
  const { automation } = sidebarSections(threads, agents, NOW, [], []);
  const b = automation.find(run => run.id === "mxrunbbbbbbbbb");
  assert.equal(b?.name, "Build the factory lane");
  assert.equal(b?.state, "working");
  assert.equal(automation.find(run => run.id === "mxrunaaaaaaaaa")?.name, "mxrunaaaaaaaaa", "a placeholder run title shows the run id");
});

test("an archived run thread leaves Automation unless a member waits", () => {
  const archived = [{ id: "th_old", status: "archived", patternRun: "mxrunoldoldold", updatedAt: NOW - 99 }];
  assert.deepEqual(sidebarSections(archived, [], NOW, [], []).automation, []);
  const waiting = [{ ...archived[0], sessions: ["claude#0000000000000002"] }];
  assert.deepEqual(sidebarSections(waiting, agents, NOW, [], []).automation.map(run => run.id), ["mxrunoldoldold"]);
});

test("two runs of one pattern are named by their task, with the pattern as secondary text", () => {
  const twins = [
    { id: "th_twin_a", title: "run mxtwinaaaaaaaaa", patternRun: "mxtwinaaaaaaaaa", sessions: ["claude#00000000000000a1"], updatedAt: NOW - 5 },
    { id: "th_twin_b", title: "run mxtwinbbbbbbbbb", patternRun: "mxtwinbbbbbbbbb", sessions: ["claude#00000000000000b9"], updatedAt: NOW - 6 },
  ];
  const twinRuns = [
    { id: "mxtwinaaaaaaaaa", pattern: "feature", status: "running", task: "Split the sidebar\nthe detail line" },
    { id: "mxtwinbbbbbbbbb", pattern: "feature", status: "running", task: "Title team threads" },
  ];
  const { automation } = sidebarSections(twins, agents, NOW, [], twinRuns);
  assert.deepEqual(automation.map(run => run.name), ["Split the sidebar", "Title team threads"]);
  assert.deepEqual(automation.map(run => run.pattern), ["feature", "feature"]);
});

test("a run thread title that is not the placeholder wins over the run task", () => {
  const titled = [{ id: "th_t", title: "Operator names this", patternRun: "mxtitledtitled", sessions: ["claude#00000000000000a1"], updatedAt: NOW }];
  const { automation } = sidebarSections(titled, agents, NOW, [], [{ id: "mxtitledtitled", pattern: "feature", status: "running", task: "Some task" }]);
  assert.equal(automation[0].name, "Operator names this");
});
