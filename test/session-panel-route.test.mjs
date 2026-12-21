import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applySessionPanelTabPromotion, openSessionPick, openSessionRoute, openSessionTab, promoteSessionPanelTab,
  sessionHashOmitsTab, threadForSession, threadHasDiff,
} from "../web/lib/session-panel-route.js";
import { selectionHash, parseSelection } from "../web/lib/selection.js";

const thread = { id: "th_00000000000000a1", branch: "feat/x", worktree: "/tmp/wt", sessions: ["claude#lead"] };

test("threadHasDiff needs branch and worktree", () => {
  assert.equal(threadHasDiff(thread), true);
  assert.equal(threadHasDiff({ branch: "a" }), false);
  assert.equal(threadHasDiff(undefined), false);
});

test("openSessionTab keeps a run on subagents before diff", () => {
  assert.equal(openSessionTab({ thread, run: "run-1" }), "subagents");
  assert.equal(openSessionTab({ thread }), "diff");
  assert.equal(openSessionTab({ run: "run-1" }), "subagents");
  assert.equal(openSessionTab({}), "");
});

test("openSessionRoute round-trips a threaded session on diff", () => {
  const pick = openSessionRoute({ project: "demo", harness: "claude", session: "claude#lead", thread });
  assert.equal(pick.tab, "diff");
  const hash = selectionHash(pick);
  assert.equal(parseSelection(hash).tab, "diff");
});

test("openSessionRoute keeps subagents and the run id", () => {
  const pick = openSessionRoute({ project: "demo", harness: "claude", session: "claude#lead", thread, run: "run-1" });
  assert.equal(pick.tab, "subagents");
  assert.equal(pick.run, "run-1");
  const back = parseSelection(selectionHash(pick));
  assert.equal(back.tab, "subagents");
  assert.equal(back.run, "run-1");
});

test("openSessionPick omits tab when the thread is unknown", () => {
  const pick = openSessionPick({ project: "demo", harness: "claude", session: "claude#lead" });
  assert.equal(pick.tab, undefined);
  assert.equal(sessionHashOmitsTab(selectionHash(pick)), true);
});

test("promoteSessionPanelTab fires only when the hash omitted tab", () => {
  const hash = selectionHash({ project: "demo", level: "session", harness: "claude", session: "claude#lead" });
  assert.equal(promoteSessionPanelTab({ level: "session", session: "claude#lead", thread, hash: "#" + hash }), "diff");
  assert.equal(promoteSessionPanelTab({ level: "session", session: "claude#lead", thread, hash: "#" + hash + "&tab=activity" }), null);
});

test("applySessionPanelTabPromotion navigates once threads arrive", () => {
  const hash = "#" + selectionHash({ project: "demo", level: "session", harness: "claude", session: "claude#lead" });
  const selected = parseSelection(hash.slice(1));
  let seen = 0;
  applySessionPanelTabPromotion({ ready: true, level: "session", project: "demo", selected, currentThread: thread, hash, navigate: next => { seen++; assert.equal(next.tab, "diff"); } });
  assert.equal(seen, 1);
});

test("threadForSession finds the owning thread", () => {
  assert.equal(threadForSession([thread], "claude#lead"), thread);
  assert.equal(threadForSession([thread], "claude#other"), undefined);
});

test("openSessionPick ignores a stale activity tab when the thread can diff", () => {
  const multi = { ...thread, sessions: ["claude#lead", "codex#child"] };
  const pick = openSessionPick({ project: "demo", harness: "codex", session: "codex#child", thread: multi });
  assert.equal(pick.tab, "diff");
});

test("openSessionPick routes a tasks owner open to diff", () => {
  const pick = openSessionPick({ project: "demo", harness: "claude", session: "claude#lead", threads: [thread] });
  assert.equal(pick.tab, "diff");
  assert.equal(openSessionPick({ project: "demo", harness: "claude", session: "claude#lead", tab: "activity" }).tab, "activity");
});
