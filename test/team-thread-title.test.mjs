// A team run's thread takes its task's title, else the pattern and role (docs/threads.md "Naming"); the title beats the
// session's activity line and prompt, and an operator rename still freezes it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nextTitle, runTitleOf, threadSessionsOf } from "../lib/threads.ts";

const ROOT = "/repo/demo";
const TREE = `${ROOT}/.claude/worktrees/feature-1`;
const BRIEF = 'Pattern "feature" run r1, role "engineer".';

test("runTitleOf is the run's task first line, clipped to 60, else the pattern and role", () => {
  assert.equal(runTitleOf({ task: "Ship the phone loop\nmore detail", pattern: "feature" }, "engineer"), "Ship the phone loop");
  assert.equal(runTitleOf({ task: "x".repeat(90), pattern: "feature" }, "engineer").length, 60);
  assert.equal(runTitleOf({ task: "  \n  ", pattern: "feature" }, "engineer"), "feature · engineer");
  assert.equal(runTitleOf({ pattern: "factory" }, undefined), "factory");
  assert.equal(runTitleOf({ pattern: "" }, "engineer"), "engineer");
  assert.equal(runTitleOf(undefined, "engineer"), "");
});

test("a team thread takes its run title over the lead's activity line and brief, and keeps an operator rename", () => {
  const lead = { runTitle: "Ship the phone loop", activity: "Editing files", prompt: BRIEF };
  assert.equal(nextTitle({ title: BRIEF, titleSource: null, worktree: TREE }, lead, ROOT), "Ship the phone loop");
  assert.equal(nextTitle({ title: "run r1", titleSource: "auto", worktree: TREE }, lead, ROOT), "Ship the phone loop");
  assert.equal(nextTitle({ title: "Ship the phone loop", titleSource: "auto", worktree: TREE }, lead, ROOT), null);
  assert.equal(nextTitle({ title: "Mine", titleSource: "operator", worktree: TREE }, lead, ROOT), null);
});

test("threadSessionsOf carries each run session's title, and a session outside a run has none", () => {
  const a = "engineer-run#0000000000000001";
  const b = "claude#0000000000000002";
  const rows = threadSessionsOf({
    sessions: [{ id: a, cwd: TREE }, { id: b, cwd: ROOT }],
    owned: [{ address: a, cwd: TREE, patternRun: "r1" }],
    root: ROOT,
    runTitles: new Map([[a, "Ship the phone loop"]]),
  });
  assert.equal(rows.find(row => row.address === a).runTitle, "Ship the phone loop");
  assert.equal(rows.find(row => row.address === b).runTitle, "");
});
