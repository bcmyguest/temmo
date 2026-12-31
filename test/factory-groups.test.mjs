// The Factory page's Working now and Stopped split follows the Tasks page's owner states, so the two pages never disagree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { groupBoard } from "../web/lib/factory-groups.js";
import { ownerStatesOf } from "../web/lib/session-state.js";
import { factoryHome } from "../lib/factory-home.ts";

const NOW = new Date(2026, 11, 30, 12, 0).getTime();
const live = { id: "claude#1", online: true, runnerStatus: "running", lastTime: NOW / 1000 };
const idle = { id: "claude#2", online: true, lastTime: NOW / 1000 };
const row = (id, status, owner, extra = {}) => ({ id, title: id, status, owner, updated: NOW, progress: [], ...extra });

test("a build or review is working only while its owner is live or runs jobs", () => {
  const board = factoryHome({ now: NOW, tasks: [
    row("on", "building", "claude#1"),
    row("off", "building", "claude#2"),
    row("gone", "review", "claude#9"),
    row("jobs", "building", "claude#2", { ownerRunningJobs: 1 }),
  ] }).board;
  const { working, stopped } = groupBoard(board, ownerStatesOf([live, idle], NOW));
  assert.deepEqual(working.map(task => task.id), ["on", "jobs"]);
  assert.deepEqual(stopped.map(task => task.id), ["off", "gone"]);
});

test("a blocked task and a stale review are stopped, never working", () => {
  const board = factoryHome({ now: NOW, tasks: [
    row("blocked", "blocked", "claude#1"),
    row("stale", "review", "claude#1", { review: { decision: "", stale: true } }),
  ] }).board;
  const { working, stopped } = groupBoard(board, ownerStatesOf([live], NOW));
  assert.deepEqual(working, []);
  assert.deepEqual(stopped.map(task => task.id), ["blocked", "stale"]);
});
