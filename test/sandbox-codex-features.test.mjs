// The Codex features a sandboxed session turns off, and the host Codex config that stays as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexFeaturesToml, codexMcpToml } from "../lib/sandbox-app.ts";
import { ensureCodexMcpServers } from "../lib/setup.ts";

// Built-in Codex features the sandbox switches off, each a [features] key in the installed Codex (0.171.0 and 0.178.0 binaries).
const OFF = ["apps", "plugins", "image_generation", "tool_suggest"];

test("CODEX_SANDBOX_FEATURES turns off every listed Codex feature", () => {
  for (const key of OFF) assert.equal(CODEX_SANDBOX_FEATURES[key], false, key);
});

test("a sandboxed Codex config.toml disables each listed feature in its [features] table", () => {
  const toml = codexMcpToml("demo");
  const features = /^\[features\]\n([^[]*)/m.exec(toml)?.[1] ?? "";
  for (const key of OFF) assert.match(features, new RegExp(`^${key} = false$`, "m"), key);
});

test("a Codex builder's [features] keeps every lockdown beside its hooks", () => {
  const toml = codexFeaturesToml({ hooks: true });
  for (const key of OFF) assert.match(toml, new RegExp(`^${key} = false$`, "m"), key);
  assert.match(toml, /^hooks = true$/m);
});

test("the host Codex config gets no [features] table from the sandbox policy", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "codex-host-"));
  try {
    const file = path.join(dir, "config.toml");
    ensureCodexMcpServers(file, dir);
    const host = readFileSync(file, "utf8");
    assert.doesNotMatch(host, /^\[features\]/m);
    for (const key of ["image_generation", "tool_suggest"]) assert.doesNotMatch(host, new RegExp(`^${key} = `, "m"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
