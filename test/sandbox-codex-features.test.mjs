// A sandboxed Codex turns off the built-in browser, computer-use, image and suggestion tools as well as connectors and plugins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexFeaturesToml, codexMcpToml } from "../lib/sandbox-app.ts";

const LOCKED = ["apps", "plugins", "browser_use", "computer_use", "image_generation", "tool_suggest"];

// The keys of the [features] table, read back from the generated TOML.
const featureTable = (toml) => {
  const block = toml.match(/^\[features\]\n([\s\S]*?)\n\n/m);
  assert.ok(block, "the config has a [features] table");
  return Object.fromEntries(block[1].split("\n").map((line) => line.split(" = ")));
};

test("CODEX_SANDBOX_FEATURES turns off each listed feature", () => {
  for (const name of LOCKED) assert.equal(CODEX_SANDBOX_FEATURES[name], false, name);
});

test("the sandboxed Codex config.toml disables each listed feature", () => {
  const table = featureTable(codexMcpToml("demo"));
  for (const name of LOCKED) assert.equal(table[name], "false", name);
});

test("a Codex builder keeps the lockdown beside its hooks", () => {
  const table = featureTable(codexFeaturesToml({ hooks: true }) + "\n");
  for (const name of LOCKED) assert.equal(table[name], "false", name);
  assert.equal(table.hooks, "true");
});
