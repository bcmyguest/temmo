// The run view's Switch model choices (web/lib/pattern-view.js): the lists' harness:model labels, the one an instance runs on left out,
// and the label an instance runs on after a failover.
import assert from "node:assert/strict";
import { test } from "node:test";
import { instanceLabel, switchChoices } from "../web/lib/pattern-view.js";

const pm = { id: "pm", harness: "cursor", model: "auto" };

test("switchChoices lists every model the lists offer, without the one the instance runs on", () => {
  const models = { claude: ["claude-haiku-5-5", "claude-opus-5-5"], cursor: ["auto"], codex: [] };
  assert.deepEqual(switchChoices(models, "claude:claude-opus-5-5"), ["claude:claude-haiku-5-5", "cursor:auto"]);
  assert.deepEqual(switchChoices(models, "cursor:auto"), ["claude:claude-haiku-5-5", "claude:claude-opus-5-5"]);
  assert.deepEqual(switchChoices({}, "cursor:auto"), []);
});

test("instanceLabel is the role's own harness:model until a failover moves that instance", () => {
  assert.equal(instanceLabel({ failovers: [] }, pm, 0), "cursor:auto");
  assert.equal(instanceLabel({ failovers: [{ role: "pm", index: 1, to: "claude:claude-haiku-5-5" }] }, pm, 0), "cursor:auto");
  assert.equal(instanceLabel({ failovers: [{ role: "pm", index: 0, to: "claude:claude-haiku-5-5" }] }, pm, 0), "claude:claude-haiku-5-5");
  assert.equal(instanceLabel({}, { id: "dev", harness: "codex" }, 0), "codex");
});
