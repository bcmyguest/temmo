import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// docs/code-landing.md marks F1 and F6 done and the forge wired (test/forge-land-path.test.mjs).
// No line may still describe them as pending, unwired or proposed.
const text = readFileSync(new URL("../docs/code-landing.md", import.meta.url), "utf8");
const STALE = /\b(Until|once) F6\b|\bF6 (wires|is merged)\b|unwired|design only/;

test("code-landing doc does not describe F6 or the forge as pending", () => {
  const stale = text.split("\n").filter((line) => STALE.test(line));
  assert.deepEqual(stale, []);
});
