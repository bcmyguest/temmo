// Team threads (docs/threads.md "Naming"): titled from their task, else pattern and role; left out of the Start in
// picker; each session row names its role and harness:model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { teamThreadTitle, withTeamTitles } from "../lib/team-thread-title.ts";
import { startInThreads } from "../web/lib/threads.js";
import { sessionRowDetail } from "../web/lib/agent-detail.js";

const LEAD = "claude#00000000000000a1";
const REVIEWER = "codex#00000000000000b2";
const run = {
  id: "mxkvgvfi9cad39", pattern: "feature", task: "Build one task from the store",
  definition: { name: "feature", roles: [{ id: "engineer" }, { id: "reviewer" }] },
  instances: { engineer: [LEAD], reviewer: [REVIEWER] },
};
const brief = 'Pattern "feature" run mxkvgvfi9cad39, role "engineer".';
const thread = { id: "th_0000000000000001", title: brief, titleSource: "auto", patternRun: run.id, leadSession: LEAD, sessions: [LEAD, REVIEWER] };
const task = { id: "title-team-threads", title: "Title team threads from their task", run: run.id, status: "building" };

test("a team thread takes the title of the task its run builds, not the brief's first line", () => {
  assert.equal(teamThreadTitle(thread, { runs: [run], tasks: [{ id: "other", title: "Other", run: "elsewhere" }, task] }), task.title);
});

test("a task whose id equals the run's task field wins over another task that names the run", () => {
  const named = { ...run, task: "exact-task" };
  const tasks = [task, { id: "exact-task", title: "The exact task", run: "elsewhere" }];
  assert.equal(teamThreadTitle(thread, { runs: [named], tasks }), "The exact task");
});

test("without a task the title falls back to the pattern and the lead's role", () => {
  assert.equal(teamThreadTitle(thread, { runs: [run], tasks: [] }), "feature · engineer");
  // No lead recorded: the first listed session names the role.
  assert.equal(teamThreadTitle({ ...thread, leadSession: null, sessions: [REVIEWER] }, { runs: [run] }), "feature · reviewer");
  // A run that keeps first instances in sessions only.
  const older = { id: run.id, pattern: "feature", sessions: { engineer: LEAD } };
  assert.equal(teamThreadTitle(thread, { runs: [older] }), "feature · engineer");
  // The lead holds no role in the run: the pattern alone.
  assert.equal(teamThreadTitle({ ...thread, leadSession: "pi#00000000000000c3" }, { runs: [run] }), "feature");
});

test("a thread with no pattern run, or whose run and task are unknown, keeps its title", () => {
  assert.equal(teamThreadTitle({ ...thread, patternRun: null }, { runs: [run], tasks: [task] }), null);
  assert.equal(teamThreadTitle(thread, { runs: [], tasks: [] }), null);
});

test("withTeamTitles retitles team threads in the snapshot, marks them team, and keeps an operator rename", () => {
  const operator = { id: "th_0000000000000002", title: "Fix the bus", titleSource: "auto", patternRun: null, sessions: [] };
  const renamed = { ...thread, id: "th_0000000000000003", title: "My name for it", titleSource: "operator" };
  const stored = [operator, thread, renamed];
  const shown = withTeamTitles(stored, { runs: [run], tasks: [task] });
  assert.deepEqual(shown.map(item => item.title), ["Fix the bus", task.title, "My name for it"]);
  assert.deepEqual(shown.map(item => item.team === true), [false, true, true]);
  assert.equal(shown[0], operator, "an operator thread passes through unchanged");
  assert.equal(stored[1].title, brief, "the stored row is not rewritten");
});

test("the Start in picker lists only open operator threads", () => {
  const threads = [
    { id: "a", title: "Operator", status: "active" },
    { id: "b", title: "Team", status: "active", team: true },
    { id: "c", title: "Old", status: "archived" },
    { id: "d", title: "Snoozed", status: "snoozed" },
  ];
  assert.deepEqual(startInThreads(threads).map(item => item.id), ["a", "d"]);
  assert.deepEqual(startInThreads(undefined), []);
});

test("a session row names its role, then harness:model, then where it runs", () => {
  assert.equal(sessionRowDetail({ id: LEAD, peer: "claude", role: "senior", model: "opus-5-5", where: "openshell" }), "senior · claude:opus-5-5 · openshell");
  assert.equal(sessionRowDetail({ id: REVIEWER, model: "gpt-5.6-sol" }), "codex:gpt-5.6-sol");
  assert.equal(sessionRowDetail({ id: LEAD, peer: "claude" }), "claude");
  assert.equal(sessionRowDetail(undefined), "");
});
