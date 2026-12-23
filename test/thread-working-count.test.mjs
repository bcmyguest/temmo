// A thread's "N working" counts live turns by the rule the project's running count uses, never idle processes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionCounts, workingCount } from "../web/lib/session-state.js";

const NOW = 1_800_000_000_000;
const idle = (id, extra) => ({ id, online: true, harness: "claude", ...extra });
const busy = (id, extra) => idle(id, { lastActivityAt: NOW - 1000, ...extra });
const run = (id, secondsAgo, extra) => ({ id, time: NOW / 1000 - secondsAgo, lastTime: NOW / 1000 - secondsAgo, ...extra });

test("an online session with no turn is not working", () => {
  assert.equal(workingCount([idle("claude#1")], [idle("claude#1")], NOW), 0);
});

test("a thread's count agrees with the project's running count", () => {
  const all = [busy("claude#1"), idle("claude#2"), idle("cursor#3", { online: false }), busy("codex#4", { offlineReason: "", online: true })];
  assert.equal(workingCount(all, all, NOW), 2);
  assert.equal(workingCount(all, all, NOW), sessionCounts(all, NOW).running);
});

test("a working child counts under its idle parent, once", () => {
  const all = [idle("claude#1"), busy("codex#2", { parent: "claude#1" })];
  assert.equal(workingCount([all[0]], all, NOW), 1);
  assert.equal(workingCount(all, all, NOW), 1);
});

test("a running subagent counts beside its session; a finished, quiet or child run does not", () => {
  const subagents = [run("live", 5), run("done", 5, { done: true }), run("quiet", 3600), run("child", 5, { child: true })];
  const lead = busy("claude#1", { subagents });
  assert.equal(workingCount([lead], [lead], NOW), 2);
});

test("a gone session is not working whatever its last activity", () => {
  const gone = busy("claude#1", { gone: true });
  assert.equal(workingCount([gone], [gone], NOW), 0);
});
