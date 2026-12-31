// What a thread is for, in one line (docs/threads.md "Purpose"): read from a prompt, a task or what the caller stated.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nextTitle } from "../lib/threads.ts";
import { promptPurpose, startPurpose, statedPurpose, taskThreadTitle } from "../lib/thread-purpose.ts";
import { taskThreadTitle as shown } from "../web/lib/thread-groups.ts";

const ROOT = "/repo/demo";
const tasks = [{ id: "home-card", title: "Home: a card of what changed" }];

test("a purpose is the first line that says what to do, never who the agent is", () => {
  for (const [prompt, purpose] of [
    ["You are the independent reviewer.\n\nCheck the login fix on branch fix/login.", "Check the login fix on branch fix/login."],
    ["You are the independent reviewer of PR 12. Check the login fix.", "Check the login fix."],
    ["Act as a senior tester.\nTask: run the browser tests", "run the browser tests"],
    ["# Task\n\n**Goal:** ship the search page", "ship the search page"],
    ["# Fix the bus test\nmore", "Fix the bus test"],
    ["Context:\n- [temmo] note\n- Update the docs", "Update the docs"],
    ["```\nMake it fast", "Make it fast"],
    ["  Fix the   flaky\nbus test", "Fix the flaky"],
    ["You are the reviewer", ""],
    ["", ""],
    [undefined, ""],
  ]) assert.equal(promptPurpose(prompt), purpose, JSON.stringify(prompt));
  assert.equal(promptPurpose("x".repeat(90)).length, 60);
});

test("a stated purpose is one line, cut and never refused", () => {
  assert.equal(statedPurpose("  Check the\n login fix "), "Check the login fix");
  assert.equal(statedPurpose("x".repeat(900)).length, 200);
  for (const odd of [undefined, null, 3, {}]) assert.equal(statedPurpose(odd), "");
});

test("a start's purpose: what was stated, else its task's title, else its prompt", () => {
  assert.equal(startPurpose({ purpose: "Check the login fix", taskId: "home-card", prompt: "Other" }, tasks), "Check the login fix");
  assert.equal(startPurpose({ taskId: "home-card", prompt: "Read the brief" }, tasks), "Home: a card of what changed");
  assert.equal(startPurpose({ prompt: "Task home-card\nRead the brief" }, tasks), "Home: a card of what changed");
  assert.equal(startPurpose({ taskId: "gone", prompt: "Read the brief" }, tasks), "Read the brief");
  assert.equal(startPurpose({}, tasks), "");
});

test("the server and the browser name a task's thread by one rule", () => {
  assert.equal(shown, taskThreadTitle);
});

test("a purpose is the title: the lead's activity never replaces it, and an operator's name does", () => {
  const thread = { title: "Untitled", titleSource: "auto", worktree: ROOT };
  assert.equal(nextTitle({ ...thread, purpose: "Fix the bus test" }, { activity: "Reading files" }, ROOT), "Fix the bus test");
  assert.equal(nextTitle({ ...thread, title: "Fix the bus test", purpose: "Fix the bus test" }, { activity: "Reading files" }, ROOT), null);
  assert.equal(nextTitle(thread, { purpose: "Check the login fix", activity: "Reading files" }, ROOT), "Check the login fix");
  assert.equal(nextTitle({ ...thread, title: "Mine", titleSource: "operator", purpose: "Fix the bus test" }, { purpose: "Other" }, ROOT), null);
  assert.equal(nextTitle({ ...thread, titleSource: null, title: "From before" }, { purpose: "Other" }, ROOT), null);
});
