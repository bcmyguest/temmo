// Guards notif-model-fence-flakes-load: the notifications model test's fence wait must stretch with the npm test load
// factor like its other wall-clock caps, or a loaded host fails a full run with "fence timed out".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the notifications model fence deadline goes through scaled()", () => {
  const src = readFileSync(new URL("./notifications.model.test.mjs", import.meta.url), "utf8");
  const decl = src.match(/^const FENCE_MS = (.+);$/m);
  assert.ok(decl, "FENCE_MS is declared");
  assert.match(decl[1], /^scaled\(\d[\d_]*\)$/);
});
