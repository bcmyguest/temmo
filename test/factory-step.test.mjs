// The Factory page's step per task: one case per step, each failure, no PR, no GitHub answer, and signals that disagree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { taskStep } from "../lib/factory-step.ts";
import { splitStopped } from "../web/lib/factory-groups.js";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const OFF = { sweeping: false, reviewing: false, reviewers: new Set() };
const ON = { ...OFF, sweeping: true, reviewers: new Set(["claude#rev"]) };
const task = (status, over = {}) => ({ id: "t", status, progress: [], ...over });
const pr = (checks, over = {}) => ({ headSha: HEAD, checks, approved: false, ...over });
const note = (by, text, at = 10) => ({ by, text, at });
const bounced = (at = 10, sha = HEAD) => note("merge-sweep", `bounced #7 at ${sha}: failing checks: test, lint, test, docs; failing tests: a b`, at);
const approved = (at = 5) => note("claude#rev", `approved ${HEAD} risk low: small, PR #7`, at);

test("build: a building task with no open PR", () => {
  assert.deepEqual(taskStep(task("building"), undefined, ON), { step: "build" });
});

test("check: the PR's checks are running", () => {
  assert.deepEqual(taskStep(task("building"), pr("pending"), ON), { step: "check" });
});

test("review: by task status, by a reviewer session, or by green checks with no approval", () => {
  assert.deepEqual(taskStep(task("review"), undefined, OFF), { step: "review" });
  assert.deepEqual(taskStep(task("building"), undefined, { ...ON, reviewing: true }), { step: "review" });
  assert.deepEqual(taskStep(task("building"), pr("success"), ON), { step: "review" });
});

test("land: an approved head while the merge sweep runs, and only then", () => {
  assert.deepEqual(taskStep(task("review"), pr("success", { approved: true }), ON), { step: "land" });
  assert.deepEqual(taskStep(task("review"), pr("success", { approved: true }), OFF), { step: "review" });
});

test("land: an open merge question or a Merge answer, until a later sweep note reopens the PR", () => {
  const question = { by: "merge-sweep", text: "Merge #7?", options: ["Merge", "Hold"], at: 20 };
  assert.equal(taskStep(task("review", { question }), undefined, OFF).step, "land");
  assert.equal(taskStep(task("review", { question: { ...question, answer: { text: "Merge" } } }), undefined, OFF).step, "land");
  assert.equal(taskStep(task("review", { question: { ...question, answer: { text: "Hold" } } }), undefined, OFF).step, "review");
  assert.equal(taskStep(task("review", { question: { ...question, by: "pm" } }), undefined, OFF).step, "review");
  assert.deepEqual(taskStep(task("building", { question, progress: [bounced(30)] }), undefined, ON), { step: "check", failure: "checks failed: test, lint and 1 more", failedAt: 30 });
});

test("failure: the PR's checks failed, with the names the sweep noted for the same head", () => {
  assert.deepEqual(taskStep(task("building"), pr("failure"), ON), { step: "check", failure: "checks failed" });
  assert.deepEqual(taskStep(task("building", { progress: [bounced()] }), pr("failure"), ON), { step: "check", failure: "checks failed: test, lint and 1 more", failedAt: 10 });
});

test("failure: the task's own check failed", () => {
  const review = { check: { code: 1 }, at: 9 };
  assert.deepEqual(taskStep(task("review", { review }), undefined, OFF), { step: "review", failure: "its own check failed", failedAt: 9 });
  assert.deepEqual(taskStep(task("review", { review: { ...review, check: { code: 0 } } }), undefined, OFF), { step: "review" });
});

test("failure: a refused merge names its reason while the task is blocked", () => {
  const progress = [approved(), note("merge-sweep", `merge refused #7 at ${HEAD}: conflict with main; rebase onto main and push`)];
  assert.deepEqual(taskStep(task("blocked", { progress }), undefined, ON), { step: "land", failure: "merge refused: conflict with main", failedAt: 10 });
  assert.deepEqual(taskStep(task("building", { progress }), undefined, ON), { step: "build" });
});

test("GitHub unreachable: notes and status decide, and a bounce ends once someone moves on", () => {
  assert.equal(taskStep(task("building", { progress: [bounced(), note("factory-stall", "stall: woke", 11)] }), undefined, ON).failure, "checks failed: test, lint and 1 more");
  assert.deepEqual(taskStep(task("building", { progress: [bounced(), note("claude#1", "pushed a fix", 11)] }), undefined, ON), { step: "build" });
  assert.deepEqual(taskStep(task("review", { progress: [bounced()] }), undefined, ON), { step: "review" });
});

test("GitHub unreachable: a trusted approval on a task with a PR is in the sweep until the sweep reopens it", () => {
  assert.deepEqual(taskStep(task("review", { progress: [approved()] }), undefined, ON), { step: "land" });
  assert.deepEqual(taskStep(task("review", { progress: [{ ...approved(), by: "claude#stranger" }] }), undefined, ON), { step: "review" });
  assert.deepEqual(taskStep(task("review", { progress: [note("claude#rev", `approved ${HEAD}`)] }), undefined, ON), { step: "review" }, "no PR is named");
  assert.deepEqual(taskStep(task("review", { progress: [approved(), note("merge-sweep", `review requested #7 at ${OLD}: x`, 11)] }), undefined, ON), { step: "review" });
});

test("a fresh PR list beats an older note: a new head, or checks that pass now, clears the failure", () => {
  assert.deepEqual(taskStep(task("building", { progress: [bounced(10, OLD)] }), pr("pending"), ON), { step: "check" });
  assert.deepEqual(taskStep(task("building", { progress: [bounced()] }), pr("success"), ON), { step: "review" });
});

test("conflicting signals: the furthest step wins, and a failure stays in words", () => {
  assert.deepEqual(taskStep(task("building"), pr("pending", { approved: true }), ON), { step: "land" });
  assert.deepEqual(taskStep(task("review"), pr("pending"), ON), { step: "review" });
  assert.deepEqual(taskStep(task("review"), pr("failure", { approved: true }), ON), { step: "review", failure: "checks failed" });
});

test("a PR that reports no checks is unknown, so the task stays at Build", () => {
  assert.deepEqual(taskStep(task("building"), pr("none"), ON), { step: "build" });
});

test("stopped tasks split into failures of the last 24 hours and the rest, newest first, three shown", () => {
  const HOUR = 3_600_000, now = 1000 * HOUR;
  const item = (id, hoursAgo, over = {}) => ({ id, updated: now - hoursAgo * HOUR, ...over });
  const { failed, rest } = splitStopped([item("old", 90), item("new", 1), item("f", 2, { failure: "checks failed" }), item("mid", 5), item("late", 7),
    item("stale", 3, { failure: "checks failed", failedAt: now - 25 * HOUR })], now);
  assert.deepEqual([failed.count, failed.shown.map(t => t.id)], [1, ["f"]]);
  assert.deepEqual([rest.count, rest.shown.map(t => t.id)], [5, ["new", "stale", "mid"]]);
});
