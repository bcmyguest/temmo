// A sandboxed Codex turns off every built-in feature a headless builder never uses: browser, computer use, image generation and tool suggestions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexFeaturesToml, codexMcpToml } from "../lib/sandbox-app.ts";

// Each key is a [features] entry in codex-rs/features/src/lib.rs (openai/codex main), default_enabled = true there.
const LOCKED = ["apps", "plugins", "browser_use", "computer_use", "image_generation", "tool_suggest"];

const isOff = (toml, key) => new RegExp(`^${key} = false$`, "m").test(toml);

test("CODEX_SANDBOX_FEATURES turns off each locked Codex feature", () => {
  for (const key of LOCKED) assert.equal(CODEX_SANDBOX_FEATURES[key], false, key);
});

test("the generated sandbox Codex config.toml disables each locked feature", () => {
  const toml = codexMcpToml("demo");
  for (const key of LOCKED) assert.ok(isOff(toml, key), `${key} is not false in config.toml`);
});

test("a Codex builder's features keep every lockdown beside its hooks", () => {
  const toml = codexFeaturesToml({ hooks: true });
  for (const key of LOCKED) assert.ok(isOff(toml, key), `${key} is not false beside hooks`);
  assert.match(toml, /^hooks = true$/m);
});
