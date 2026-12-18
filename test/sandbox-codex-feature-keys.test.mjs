// The Codex [features] keys a sandbox home turns off exist in Codex itself: a misspelt key is only a startup warning
// ("unknown feature key in config"), so the feature would stay on with nothing failing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";

// Stable keys from openai/codex codex-rs/features/src/lib.rs at 524241f3d85ae6179be50245b0839781d8d238dd (2026-12-17),
// each default_enabled: true. "hooks" is the key of Feature::CodexHooks. The sandbox runs codex 0.171.0, whose
// `codex features list` (2026-12-18, from the npm package @openai/codex@0.171.0-linux-x64) prints the same seven keys as
// stable and true; with the config.toml codexFeaturesToml({ hooks: true }) writes, it prints the six switched keys false: apps, browser_use, computer_use, hooks, image_generation, plugins, tool_suggest.
const CODEX_FEATURE_KEYS = ["apps", "plugins", "browser_use", "computer_use", "image_generation", "tool_suggest", "hooks"];

test("every feature a sandboxed Codex turns off is a real Codex feature key", () => {
  for (const key of Object.keys(CODEX_SANDBOX_FEATURES)) assert.ok(CODEX_FEATURE_KEYS.includes(key), `unknown Codex feature key: ${key}`);
});
