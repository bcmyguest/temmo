// The Codex features a sandboxed Codex switches off, and the host's own Codex config that must not carry them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexMcpToml } from "../lib/sandbox-app.ts";
import { ensureCodexMcpServers } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

// Codex's built-in browser, computer use, image generation and tool suggestions: none belongs in a sandboxed builder.
const OFF = ["browser_use", "computer_use", "image_generation", "tool_suggest"];

test("CODEX_SANDBOX_FEATURES turns off the built-in browser, computer-use, image and tool-suggestion features", () => {
  for (const name of OFF) assert.equal(CODEX_SANDBOX_FEATURES[name], false, `${name} is on in the sandbox`);
});

test("a sandboxed Codex config.toml sets each listed feature to false in its [features] table", () => {
  const toml = codexMcpToml("demo");
  for (const name of OFF) assert.match(toml, new RegExp(`^${name} = false$`, "m"), name);
});

test("the host's Codex config carries none of the sandbox feature switches", (t) => {
  const home = tempDir(t, "aic-codex-host-");
  const file = path.join(home, ".codex", "config.toml");
  ensureCodexMcpServers(file, path.join(home, "codex-plugin"));
  const text = readFileSync(file, "utf8");
  for (const name of OFF) assert.doesNotMatch(text, new RegExp(name), name);
});
