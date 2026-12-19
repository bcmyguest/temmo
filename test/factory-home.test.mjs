// Factory Home's data (lib/factory-home.ts): the merge questions, the unsettled runs, today's runs and done tasks, the schedules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { factoryHome } from "../lib/factory-home.ts";

const NOW = new Date(2026, 11, 17, 15, 30).getTime();
const TODAY = new Date(2026, 11, 17, 9, 0).getTime();
const YESTERDAY = new Date(2026, 11, 16, 23, 0).getTime();
const SELF = "claude#aaaaaaaaaaaaaaaa";
const LEAD = "claude#bbbbbbbbbbbbbbbb";
const H1 = "a".repeat(40);
const H2 = "b".repeat(40);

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

test("today counts merged, bounced, released and failed from today's progress lines, not earlier ones or run statuses", () => {
  const tasks = [
    { id: "t1", title: "T1", status: "done", progress: [{ at: TODAY, by: "merge-sweep", text: "merged #12 at " + H1 }] },
    { id: "t2", title: "T2", status: "done", progress: [{ at: TODAY, by: "factory-tick", text: "reconciled: https://github.com/o/r/pull/13 merged" }] },
    { id: "t3", title: "T3", status: "building", progress: [{ at: TODAY, by: "merge-sweep", text: "bounced #14 at " + H1 + ": failing checks: lint" }] },
    { id: "t4", title: "T4", status: "decided", progress: [{ at: TODAY, by: "factory-tick", text: "released: run abc is failed while this task was building under claude#x" }] },
    { id: "t5", title: "T5", status: "blocked", progress: [{ at: TODAY, by: "merge-sweep", text: "merge refused #15 at " + H1 + ": checks red; rebase onto main and push" }] },
    { id: "t6", title: "T6", status: "done", progress: [{ at: YESTERDAY, by: "merge-sweep", text: "merged #16 at " + H1 }] },
    { id: "t7", title: "T7", status: "review", progress: [{ at: TODAY, by: "lane", text: "ready for review at " + H1 }] },
  ];
  const runs = [{ id: "r1", status: "failed", startedAt: TODAY }];
  const { today } = factoryHome({ tasks, runs, schedules: [], now: NOW });
  assert.deepEqual(today, { merged: 2, bounced: 1, released: 1, failed: 1 });
});

test("next to merge lists review tasks whose latest approved head is on the task, with the PR it names", () => {
  const tasks = [
    { id: "p", title: "P", status: "review", progress: [
      { at: TODAY, by: "lane", text: "PR #21 https://github.com/o/r/pull/21 opened" },
      { at: TODAY, by: "reviewer", text: "approved " + H1 },
    ] },
    { id: "q", title: "Q", status: "review", progress: [{ at: TODAY, by: "reviewer", text: "approved " + H1 }] },
    { id: "r", title: "R", status: "review", progress: [{ at: TODAY, by: "reviewer", text: "findings: none" }] },
    { id: "s", title: "S", status: "done", progress: [{ at: TODAY, by: "reviewer", text: "approved " + H1 }] },
    { id: "t", title: "T", status: "review", progress: [
      { at: TODAY, by: "reviewer", text: "approved " + H1 },
      { at: TODAY, by: "reviewer", text: "approved " + H2 },
    ] },
  ];
  const { nextToMerge } = factoryHome({ tasks, runs: [], schedules: [], now: NOW });
  assert.deepEqual(nextToMerge, [
    { id: "p", title: "P", head: H1, pr: 21, url: "https://github.com/o/r/pull/21" },
    { id: "q", title: "Q", head: H1, pr: null, url: null },
    { id: "t", title: "T", head: H2, pr: null, url: null },
  ]);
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
  assert.deepEqual(home, { needsYou: [], inProgress: [], today: { merged: 0, bounced: 0, released: 0, failed: 0 }, nextToMerge: [], automations: [] });
});
