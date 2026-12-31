import assert from "node:assert/strict";
import { test } from "node:test";
import { liveOwnersOf } from "../web/lib/session-state.js";

test("the live owners are the agents isLive counts, never gone ones", () => {
  const NOW = 1_000_000;
  const live = { id: "claude#1", online: true, runnerStatus: "running", lastTime: NOW / 1000 };
  const gone = { id: "claude#2", gone: true, online: true, runnerStatus: "running", lastTime: NOW / 1000 };
  assert.deepEqual([...liveOwnersOf([live, gone], NOW)], ["claude#1"]);
});
