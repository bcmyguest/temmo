// A sandboxed Codex turns off every built-in feature a headless builder never uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexFeaturesToml, codexMcpToml } from "../lib/sandbox-app.ts";

const OFF = ["apps", "plugins", "browser_use", "computer_use", "image_generation", "tool_suggest"];

test("CODEX_SANDBOX_FEATURES turns off the browser, computer-use, image and tool-suggestion features", () => {
  for (const name of OFF) assert.equal(CODEX_SANDBOX_FEATURES[name], false, name);
});

test("a sandboxed Codex's config.toml disables each listed feature", () => {
  const toml = codexMcpToml("demo");
  for (const name of OFF) assert.match(toml, new RegExp(`^${name} = false$`, "m"), name);
  assert.match(codexFeaturesToml({ hooks: true }), /^hooks = true$/m);
});
