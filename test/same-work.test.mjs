// Which open thread is already on what a prompt names (docs/threads.md "Reuse"): exact links only.
import assert from "node:assert/strict";
import test from "node:test";
import { sameWork } from "../web/lib/same-work.ts";

const REPO = "https://github.com/acme/app";
const thread = (id, extra = {}) => ({ id, title: "Thread " + id, status: "active", sessions: [], prs: [], updatedAt: 1, ...extra });
const found = (text, threads, more = {}) => sameWork({ text, threads, ...more })?.id;

test("a pull request matches by number and by link, in its own repository only", () => {
  const threads = [thread("a", { prs: [{ number: 12, url: REPO + "/pull/12", head: "feat/x", state: "open" }] })];
  for (const text of ["Finish #12", "look at PR 12.", "pull request #12 fails", `see ${REPO}/pull/12/files`, "(#12)"]) assert.equal(found(text, threads), "a", text);
  for (const text of ["Finish #121", "12 files", "step 12", "https://github.com/other/app/pull/12", "a#12", "PR 1", ""]) assert.equal(found(text, threads), undefined, text);
});

test("an issue matches a thread whose title or purpose names it", () => {
  const threads = [thread("a", { title: "Login fix", purpose: `Fix ${REPO}/issues/40` }), thread("b", { title: "Close #41" })];
  assert.equal(found(`${REPO}/issues/40 is back`, threads), "a");
  assert.equal(found("issue 41 again", threads), "b");
  assert.equal(found(`${REPO}/issues/41`, threads), undefined, "a bare number in an unknown repository is no link");
  assert.equal(found(`${REPO}/issues/41`, [...threads, thread("c", { prs: [{ number: 9, url: REPO + "/pull/9" }] })]), "b");
});

test("a number the title's cut may have shortened is no link", () => {
  const cut = ("Fix the login page that breaks for everyone after issue #1234".padStart(63, "x")).slice(0, 60);
  assert.equal(cut.endsWith("#1"), true, cut);
  assert.equal(found("Look at #1", [thread("a", { title: cut })]), undefined);
});

test("a branch matches as a whole word, never main or a plain word", () => {
  const threads = [thread("a", { branch: "feat/login" }), thread("b", { branch: "main" }), thread("c", { branch: "fix" })];
  assert.equal(found("Rebase feat/login.", threads), "a");
  assert.equal(found("Rebase `feat/login` please", threads), "a");
  for (const text of ["Rebase feat/login-page", "origin/feat/login2", "merge main", "fix it"]) assert.equal(found(text, threads), undefined, text);
  assert.equal(found("continue on lane/two", [thread("d", { prs: [{ number: 3, head: "lane/two" }] })]), "d");
});

test("a task matches the thread named for it, one of its owner's, or its branch", () => {
  const tasks = [{ id: "login-timeout-4f2a", owner: "claude#1" }, { id: "copy-91bc", review: { branch: "work/copy" } }];
  const threads = [thread("a", { sessions: ["claude#1"] }), thread("b", { branch: "work/copy" }), thread("c", { title: "Task copy-tidy-77 — tidy" })];
  assert.equal(found("pick up login-timeout-4f2a", threads, { tasks }), "a");
  assert.equal(found("review copy-91bc", threads, { tasks }), "b");
  assert.equal(found("review copy-tidy-77", threads, { tasks: [{ id: "copy-tidy-77" }] }), "c");
  assert.equal(found("the login timeout", threads, { tasks }), undefined);
  assert.equal(found("review it", [thread("d", { title: "Task it" })], { tasks: [{ id: "it" }] }), undefined, "a plain word is no task id");
});

test("a picked worktree matches its thread; archived and helper threads never do; the newest match wins", () => {
  const at = { worktree: "/p/.claude/worktrees/w" };
  assert.equal(found("anything", [thread("a", at)], { worktree: at.worktree }), "a");
  assert.equal(found("Finish feat/x", [thread("a", { branch: "feat/x", status: "archived" }), thread("b", { branch: "feat/x", parentThreadId: "z" })]), undefined);
  assert.equal(found("Finish feat/x", [thread("a", { branch: "feat/x" }), thread("b", { branch: "feat/x", updatedAt: 5 })]), "b");
});
