// The Codex features a sandboxed builder turns off: no browser, desktop control, image generation or tool suggestions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexFeaturesToml } from "../lib/sandbox-app.ts";

const SWITCHES = ["apps", "plugins", "browser_use", "computer_use", "image_generation", "tool_suggest"];

test("a sandboxed Codex turns off browser use, computer use, image generation and tool suggestions", () => {
  for (const name of ["browser_use", "computer_use", "image_generation", "tool_suggest"]) {
    assert.equal(CODEX_SANDBOX_FEATURES[name], false, name);
  }
});

test("the sandboxed Codex [features] table sets every switch to false", () => {
  const toml = codexFeaturesToml();
  for (const name of SWITCHES) assert.match(toml, new RegExp(`^${name} = false$`, "m"), name);
});
