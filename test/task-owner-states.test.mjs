import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerStatesOf, isLiveState } from "../web/lib/session-state.js";
import { agendaGroup, staleFor, stoppedNote } from "../web/lib/task-board.js";

const NOW = 30 * 24 * 3_600_000;
const live = { id: "claude#1", online: true, runnerStatus: "running", lastTime: NOW / 1000 };
const idle = { id: "claude#2", online: true, lastTime: NOW / 1000 };
const gone = { id: "claude#3", gone: true, online: true, runnerStatus: "running", lastTime: NOW / 1000 };

test("owner states name each listed agent's sessionState and leave gone agents out", () => {
  const states = ownerStatesOf([live, idle, gone], NOW);
  assert.equal(states["claude#1"], "working");
  assert.equal(states["claude#2"], "idle");
  assert.equal("claude#3" in states, false);
});

test("only working, waiting and held states count as working now", () => {
  assert.deepEqual(["waiting", "afk", "working"].map(isLiveState), [true, true, true]);
  assert.deepEqual(["idle", "failed", "offline", undefined].map(isLiveState), [false, false, false, false]);
});

test("a building task is working now only with a live owner or running jobs", () => {
  const task = { status: "building", owner: "claude#1" };
  assert.equal(agendaGroup(task, ownerStatesOf([live], NOW)), "progress");
  assert.equal(agendaGroup(task, ownerStatesOf([idle], NOW)), "stopped");
  assert.equal(agendaGroup({ ...task, owner: "claude#9" }, {}), "stopped");
  assert.equal(agendaGroup({ status: "building", ownerRunningJobs: 2 }, {}), "progress");
});

test("a stopped task with no owner says no agent and its age", () => {
  assert.equal(stoppedNote({ updated: NOW - 7 * 24 * 3_600_000 }, {}, NOW), "No agent · 7 days");
});

test("a stopped task names its owner's state, or offline when the snapshot does not list it", () => {
  const task = { owner: "claude#2", updated: NOW - 2 * 3_600_000 };
  assert.equal(stoppedNote(task, ownerStatesOf([idle], NOW), NOW), "Agent idle · 2 hours");
  assert.equal(stoppedNote({ owner: "claude#2", updated: NOW - 24 * 3_600_000 }, { "claude#2": "failed" }, NOW), "Agent failed · 1 day");
  assert.equal(stoppedNote({ owner: "claude#9", updated: NOW - 10 * 3_600_000 }, {}, NOW), "Agent offline · 10 hours");
  assert.equal(stoppedNote({ owner: "claude#2", updated: NOW - 1000 }, { "claude#2": "offline" }, NOW), "Agent offline · under an hour");
});

test("a task updated within the hour reads under an hour, not zero hours", () => {
  assert.equal(staleFor({ updated: NOW - 59 * 60_000 }, NOW), "under an hour");
  assert.equal(staleFor({ updated: NOW }, NOW), "under an hour");
  assert.equal(staleFor({ updated: NOW - 3_600_000 }, NOW), "1 hour");
});
