// What the New thread screen says a comparison spends (web/lib/compare.ts usageNote).
import assert from "node:assert/strict";
import { test } from "node:test";
import { usageNote } from "../web/lib/compare.ts";

test("only agents on the operator's plan are said to use it", () => {
  assert.equal(usageNote(["claude", "codex", "cursor"]), "All use your plan.");
  assert.equal(usageNote(["claude", "opencode"]), "OpenCode uses the model you pick; the others use your plan.");
  assert.equal(usageNote(["opencode", "opencode"]), "All use the models you pick.");
});
