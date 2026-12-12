// The Switch model control's choices and labels for a live member of a run (web/lib/pattern-view.js).
import assert from "node:assert/strict";
import { test } from "node:test";
import { memberAddress, memberLabel, switchChoices } from "../web/lib/pattern-view.js";

const role = { id: "pm", harness: "cursor", model: "auto" };

test("switchChoices lists every harness:model the lists allow, leaving out the current model", () => {
  const models = { claude: ["sonnet"], codex: [], cursor: ["auto", "deepseek"] };
  assert.deepEqual(switchChoices(models, "cursor:auto"), ["claude:sonnet", "cursor:deepseek"]);
  assert.deepEqual(switchChoices(undefined, "cursor:auto"), []);
});

test("memberLabel is the last failover's target, else the role's own harness:model", () => {
  assert.equal(memberLabel({ failovers: [] }, role, 0), "cursor:auto");
  const run = { failovers: [{ role: "pm", index: 0, from: "cursor:auto", to: "codex:gpt-6.2-sol" }, { role: "pm", index: 1, to: "claude:x" }] };
  assert.equal(memberLabel(run, role, 0), "codex:gpt-6.2-sol");
  assert.equal(memberLabel({ failovers: [] }, { id: "w", harness: "claude" }, 0), "claude");
});

test("memberAddress reads the instance's session, and instance 0 of an older run from sessions", () => {
  assert.equal(memberAddress({ instances: { pm: ["cursor#1", "cursor#2"] } }, "pm", 1), "cursor#2");
  assert.equal(memberAddress({ sessions: { pm: "cursor#1" } }, "pm", 0), "cursor#1");
  assert.equal(memberAddress({ sessions: { pm: "cursor#1" } }, "pm", 1), "");
});
