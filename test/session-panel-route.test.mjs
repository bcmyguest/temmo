import assert from "node:assert/strict";
import { test } from "node:test";
import { openSessionRoute, openSessionTab, threadForSession, threadHasDiff } from "../web/lib/session-panel-route.js";
import { selectionHash, parseSelection } from "../web/lib/selection.js";

const thread = { id: "th_00000000000000a1", branch: "feat/x", worktree: "/tmp/wt", sessions: ["claude#lead"] };

test("threadHasDiff needs branch and worktree", () => {
  assert.equal(threadHasDiff(thread), true);
  assert.equal(threadHasDiff({ branch: "a" }), false);
  assert.equal(threadHasDiff(undefined), false);
});

test("openSessionTab prefers diff over subagents when the thread can diff", () => {
  assert.equal(openSessionTab({ thread, run: "run-1" }), "diff");
  assert.equal(openSessionTab({ thread }), "diff");
  assert.equal(openSessionTab({ run: "run-1" }), "subagents");
  assert.equal(openSessionTab({}), "");
});

test("openSessionRoute round-trips through the hash", () => {
  const pick = openSessionRoute({ project: "demo", harness: "claude", session: "claude#lead", thread, run: "run-1" });
  assert.equal(pick.tab, "diff");
  assert.equal(pick.run, undefined);
  const hash = selectionHash(pick);
  const back = parseSelection(hash);
  assert.equal(back.tab, "diff");
  assert.equal(back.run, "");
});

test("threadForSession finds the owning thread", () => {
  assert.equal(threadForSession([thread], "claude#lead"), thread);
  assert.equal(threadForSession([thread], "claude#other"), undefined);
});
