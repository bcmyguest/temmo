// A sandboxed Codex has no browser, computer-use, image or tool-suggest features: each is off in the config it gets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexMcpToml } from "../lib/sandbox-app.ts";

const LOCKED = ["apps", "plugins", "browser_use", "computer_use", "image_generation", "tool_suggest"];

test("CODEX_SANDBOX_FEATURES turns off each Codex feature a sandboxed session must not reach", () => {
  for (const feature of LOCKED) assert.equal(CODEX_SANDBOX_FEATURES[feature], false, feature);
});

test("the Codex config a sandbox home gets sets each locked feature to false in its [features] table", () => {
  const toml = codexMcpToml("demo");
  const features = toml.slice(0, toml.indexOf("[mcp_servers"));
  assert.match(features, /^\[features\]\n/);
  for (const feature of LOCKED) assert.match(features, new RegExp(`^${feature} = false$`, "m"), feature);
});
