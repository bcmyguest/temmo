// The menu's "Stop turn" rule (web/lib/session-state.js canInterrupt): every session whose server route still takes a stop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canInterrupt, canStop, RECENT_MS, WORKING_MS } from "../web/lib/session-state.js";

const NOW = 1_800_000_000_000;
const CASES = {
  "waits on an approval": { lastActivityAt: NOW, pending: [{ blocking: true }] },
  "has had a tool call open past 15 minutes": { openCallAt: NOW - WORKING_MS - 1, lastActivityAt: NOW - WORKING_MS - 1 },
  "has been silent past 60 seconds": { lastActivityAt: NOW - RECENT_MS - 1 },
};

for (const [name, facts] of Object.entries(CASES)) {
  test(`a Codex or OpenCode session outside the runner can be stopped while it ${name}`, () => {
    for (const peer of ["codex", "opencode"]) {
      const session = { id: peer + "#a", peer, online: true, ...facts };
      assert.equal(canStop(session, NOW), false, "the header button hides here");
      assert.equal(canInterrupt(session, NOW), true, peer);
    }
  });
}

test("a session no route can stop offers nothing", () => {
  for (const facts of Object.values(CASES)) assert.equal(canInterrupt({ id: "claude#a", peer: "claude", online: true, ...facts }, NOW), false);
  assert.equal(canInterrupt({ id: "codex#a", peer: "codex", online: false }, NOW), false);
});

test("what the Stop button offers, the menu offers", () => {
  assert.equal(canInterrupt({ id: "claude#a", peer: "claude", runnerStatus: "running" }, NOW), true);
});
