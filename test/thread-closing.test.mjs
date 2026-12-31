// Closing on merge (docs/threads.md "Closing"): which pull requests are a thread's, what holds it open, and the pass.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REST_MS, closingPlan, createThreadClosing, prsOf } from "../web/server/thread-closing.ts";

const NOW = 1_800_000_000_000;
const ROOT = "/repo/demo";
const TREE = ROOT + "/.claude/worktrees/login";
const MERGED = [{ number: 7, state: "merged" }];
const thread = (id, more = {}) => ({ id, title: id, status: "active", createdAt: NOW - 1e7, updatedAt: NOW - 1e7, seenAt: NOW, worktree: TREE, branch: "fix/login", sessions: ["claude#1"], prs: [], ...more });
const agent = (id, more = {}) => ({ id, online: true, lastActivityAt: NOW - REST_MS, ...more });
const pr = (number, headRefName, more = {}) => ({ number, url: `https://example.invalid/pull/${number}`, state: "OPEN", headRefName, baseRefName: "main", mergedAt: null, ...more });
const project = (threads, more = {}) => ({ project: "demo", root: ROOT, threads, agents: [agent("claude#1")], items: [], branches: new Map(), folders: new Map(), liveRuns: new Set(), watched: new Set(), client: {}, refresh: async () => {}, ...more });
const numbers = (one, found, more) => prsOf(one, project([one], more), found).map(item => item.number);
const closes = (one, more) => closingPlan([project([one], more)], NOW).close.length === 1;

test("a pull request belongs to a thread by its exact branch, or because it is already on it", () => {
  assert.deepEqual(numbers(thread("t"), [pr(1, "fix/login"), pr(2, "fix/login-page"), pr(3, "main")]), [1]);
  assert.deepEqual(numbers(thread("t", { branch: "main" }), [pr(3, "main")]), []);
  assert.deepEqual(numbers(thread("t", { branch: "", prs: [{ number: 9 }] }), [pr(9, "other")]), [9]);
  assert.deepEqual(numbers(thread("t", { branch: "", worktree: "/repo/gone" }), [pr(4, "new")], { branches: new Map([[TREE, "new"]]), folders: new Map([["claude#1", TREE]]) }), [4]);
  assert.deepEqual(numbers(thread("t", { branch: "old" }), [pr(4, "new")], { branches: new Map([[TREE, "new"]]) }), [4]);
  assert.deepEqual(numbers(thread("t", { branch: "team/run-1", patternRun: "run-1" }), [pr(5, "team/run-1--login"), pr(6, "team/run-10--login")]), [5]);
});

test("a fork's branch and a merge from before the thread only share the name", () => {
  assert.deepEqual(numbers(thread("t"), [pr(1, "fix/login", { isCrossRepository: true }), pr(2, "fix/login", { state: "MERGED", mergedAt: new Date(NOW - 2e7).toISOString() })]), []);
});

test("a branch checked out in the project folder counts only for the one thread on it", () => {
  const one = thread("a", { worktree: ROOT }), two = thread("b", { worktree: ROOT });
  assert.equal(prsOf(one, project([one]), [pr(1, "fix/login")]).length, 1);
  assert.equal(prsOf(one, project([one, two]), [pr(1, "fix/login")]).length, 0);
  assert.equal(prsOf(one, project([one], { branches: new Map([[ROOT, "other"]]) }), [pr(1, "other")]).length, 0);
});

test("a thread closes once every pull request is finished and one merged", () => {
  assert.equal(closes(thread("t", { prs: MERGED })), true);
  assert.equal(closes(thread("t", { prs: [...MERGED, { number: 8, state: "closed" }] })), true);
  assert.equal(closes(thread("t", { prs: [...MERGED, { number: 8, state: "open" }] })), false);
  assert.equal(closes(thread("t", { prs: [{ number: 8, state: "closed" }] })), false);
  assert.equal(closes(thread("t")), false);
});

test("a pin, a snooze, a reopening, work, a question, an unseen failure and a live run each hold it open", () => {
  const done = more => thread("t", { prs: MERGED, ...more });
  assert.equal(closes(done({ pinned: true })), false);
  assert.equal(closes(done({ status: "snoozed" })), false);
  assert.equal(closes(done({ closedReason: "reopened" })), false);
  assert.equal(closes(done(), { agents: [agent("claude#1", { lastActivityAt: NOW - 1000 })] }), false);
  assert.equal(closes(done(), { agents: [agent("claude#1", { runnerStatus: "running", turnStartAt: NOW - 1e6, lastActivityAt: NOW - 1000 })] }), false);
  assert.equal(closes(done(), { items: [{ kind: "Question", from: "claude#1" }] }), false);
  const crash = { agents: [agent("claude#1", { online: false, offlineReason: "exited with code 1", offlineAt: NOW - 5e6, lastActivityAt: NOW - 7e6 })] };
  assert.equal(closes(done({ seenAt: NOW - 6e6 }), crash), false);
  assert.equal(closes(done({ seenAt: NOW - 4e6 }), crash), true);
  assert.equal(closes(done({ patternRun: "run-1" }), { liveRuns: new Set(["run-1"]) }), false);
  assert.equal(closes(done({ patternRun: "run-1" })), true);
});

test("a helper in another project holds the thread while it works, and closes with it when it is done", () => {
  const top = thread("top", { prs: MERGED });
  const helper = thread("helper", { parentThreadId: "top", sessions: ["codex#2"], worktree: "/repo/other", branch: "" });
  const plan = more => closingPlan([project([top]), project([helper], { project: "other", root: "/repo/other", agents: [agent("codex#2", more)] })], NOW);
  assert.deepEqual(plan({ lastActivityAt: NOW - 1000 }).close, []);
  assert.deepEqual(plan({}).close.map(item => item.id), ["top", "helper"]);
});

test("a pinned or snoozed helper stays when the thread it helped closes", () => {
  for (const kept of [{ pinned: true }, { status: "snoozed" }]) {
    const helper = thread("helper", { parentThreadId: "top", sessions: ["codex#2"], branch: "", ...kept });
    const plan = closingPlan([project([thread("top", { prs: MERGED }), helper], { agents: [agent("claude#1"), agent("codex#2")] })], NOW);
    assert.deepEqual(plan.close.map(item => item.id), ["top"]);
  }
});

test("a helper at work brings back the thread it helps, unless the operator archived it", () => {
  const helper = thread("helper", { parentThreadId: "top", sessions: ["codex#2"] });
  const agents = [agent("codex#2", { runnerStatus: "running", turnStartAt: NOW - 1000, lastActivityAt: NOW - 1000 })];
  const back = closedReason => closingPlan([project([thread("top", { status: "archived", closedReason }), helper], { agents })], NOW).reopen.map(item => item.id);
  assert.deepEqual(back("merged"), ["top"]);
  assert.deepEqual(back("quiet"), ["top"]);
  assert.deepEqual(back(null), []);
});

/** A pass over one thread with recorded store calls. */
function passing(options = {}) {
  const calls = [], lines = [];
  const one = thread("t");
  const client = {
    attachPr: async (id, value) => { calls.push(["pr", id, value.number, value.state, value.found]); return { ...one, prs: [value] }; },
    update: async (id, fields) => { calls.push(["update", id, fields]); return one; },
  };
  let at = NOW;
  const closing = createThreadClosing({ enabled: () => true, since: () => 1, trees: async () => new Map(), projects: () => [project([one], { client })], now: () => at, log: line => lines.push(line),
    prs: async () => [pr(7, "fix/login", { state: "MERGED", mergedAt: new Date(NOW).toISOString() })], ...options });
  return { closing, calls, lines, later: ms => { at += ms; } };
}

test("a pass records the merged pull request and closes its thread", async () => {
  const { closing, calls } = passing();
  await closing.pass();
  assert.deepEqual(calls, [["pr", "t", 7, "merged", true], ["update", "t", { status: "archived", closedReason: "merged" }]]);
});

test("a pass does nothing while the sweep is off", async () => {
  const { closing, calls } = passing({ enabled: () => false });
  await closing.pass();
  assert.deepEqual(calls, []);
});

test("a project whose pull requests cannot be read is asked again an hour later", async () => {
  let asked = 0;
  const { closing, calls, lines, later } = passing({ prs: async () => { asked += 1; throw new Error("no GitHub remote"); } });
  await closing.pass();
  await closing.pass();
  assert.equal(asked, 1);
  later(60 * 60_000);
  await closing.pass();
  assert.equal(asked, 2);
  assert.equal(lines.length, 2);
  assert.deepEqual(calls, []);
});
