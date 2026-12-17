// Factory Home's data (lib/factory-home.ts): the merge questions, the unsettled runs, today's runs and done tasks, the schedules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { factoryHome } from "../lib/factory-home.ts";

const NOW = new Date(2026, 11, 17, 15, 30).getTime();
const TODAY = new Date(2026, 11, 17, 9, 0).getTime();
const YESTERDAY = new Date(2026, 11, 16, 23, 0).getTime();
const SELF = "claude#aaaaaaaaaaaaaaaa";
const LEAD = "claude#bbbbbbbbbbbbbbbb";

test("needs you lists only the merge sweep's and land's unanswered questions, with their options", () => {
  // The task store keeps an operator question in task.question (lib/tasks.ts askTask); an answer moves into question.answer.
  const tasks = [
    { id: "a", title: "A", status: "review", question: { text: "Merge #12 (abc)? It touches auth.", by: "merge-sweep", at: TODAY, options: ["Merge", "Hold"] } },
    { id: "b", title: "B", status: "review", question: { text: "Merge #13? risk high", by: "land", at: TODAY, options: ["Merge", "Hold"] } },
    { id: "c", title: "C", status: "building", question: { text: "Which schema?", by: "claude#cccccccccccccccc", at: TODAY, options: ["x", "y"] } },
    { id: "d", title: "D", status: "decided" },
    { id: "e", title: "E", status: "review", question: { text: "Merge #14?", by: "merge-sweep", at: TODAY, options: ["Merge", "Hold"], answer: { text: "Merge", by: "operator", at: NOW } } },
    { id: "f", title: "F", status: "done", question: { text: "Merge #15?", by: "land", at: TODAY, options: ["Merge", "Hold"] } },
  ];
  const home = factoryHome({ tasks, runs: [], schedules: [], now: NOW });
  assert.deepEqual(home.needsYou.map((item) => item.id), ["a", "b"]);
  assert.deepEqual(home.needsYou[0], { id: "a", title: "A", question: "Merge #12 (abc)? It touches auth.", options: ["Merge", "Hold"] });
});

test("in progress shows each running or suspended run with its sessions and its unsettled tasks, and hides finished runs", () => {
  const runs = [
    { id: "run1", status: "running", pattern: "feature", task: "Build X", startedAt: TODAY, instances: { engineer: [SELF, "run:child1"], reviewer: [LEAD] }, sessions: { engineer: SELF } },
    { id: "run2", status: "suspended", pattern: "feature", task: "Build Y", startedAt: YESTERDAY, instances: {}, sessions: {} },
    { id: "run3", status: "done", pattern: "feature", task: "Old", startedAt: YESTERDAY, instances: {}, sessions: {} },
  ];
  const tasks = [
    { id: "x", title: "X", status: "building", run: "run1" },
    { id: "y", title: "Y", status: "done", run: "run1" },
    { id: "z", title: "Z", status: "review", run: "run2" },
  ];
  const { inProgress } = factoryHome({ tasks, runs, schedules: [], now: NOW });
  assert.deepEqual(inProgress.map((run) => run.id), ["run1", "run2"]);
  assert.deepEqual(inProgress[0].sessions, [SELF, LEAD]);
  assert.deepEqual(inProgress[0].tasks, [{ id: "x", title: "X", status: "building" }]);
  assert.equal(inProgress[1].status, "suspended");
});

test("today counts the runs started today by status and the tasks done today, not earlier ones", () => {
  const runs = [
    { id: "r1", status: "done", startedAt: TODAY },
    { id: "r2", status: "failed", startedAt: TODAY },
    { id: "r3", status: "running", startedAt: TODAY },
    { id: "r4", status: "done", startedAt: YESTERDAY },
  ];
  const tasks = [
    { id: "t1", title: "T1", status: "done", updated: TODAY },
    { id: "t2", title: "T2", status: "done", updated: YESTERDAY },
    { id: "t3", title: "T3", status: "review", updated: TODAY },
  ];
  const { today } = factoryHome({ tasks, runs, schedules: [], now: NOW });
  assert.deepEqual(today.runs, { done: 1, failed: 1, running: 1, suspended: 0 });
  assert.equal(today.tasksDone, 1);
});

test("automations show each schedule's interval, its last run and its next run; an unrun schedule has no last", () => {
  const schedules = [
    { name: "factory", everyMs: 600_000, command: ["node", "runner/factory-tick.mjs"], last: { status: "ok", scheduledTime: TODAY }, nextRun: NOW + 60_000 },
    { name: "prune", everyMs: 3_600_000, command: ["temmo", "prune"], last: null, nextRun: NOW + 120_000 },
  ];
  const { automations } = factoryHome({ tasks: [], runs: [], schedules, now: NOW });
  assert.deepEqual(automations, [
    { name: "factory", everyMinutes: 10, last: { status: "ok", at: TODAY }, next: NOW + 60_000 },
    { name: "prune", everyMinutes: 60, last: null, next: NOW + 120_000 },
  ]);
});

test("a project with nothing running has empty sections, and a missing schedule list is empty too", () => {
  const home = factoryHome({ tasks: [], runs: [], schedules: undefined, now: NOW });
  assert.deepEqual(home, { needsYou: [], inProgress: [], today: { runs: { done: 0, failed: 0, running: 0, suspended: 0 }, tasksDone: 0 }, automations: [] });
});
