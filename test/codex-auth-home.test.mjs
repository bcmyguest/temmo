import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toolSources } from "../lib/builder/stage.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A builder started with another HOME must not read the operator's own ~/.codex login.
test("codexAuth falls back to the env's HOME, not the process user's home", (t) => {
  const home = tempDir(t, "temmo-codex-user-");
  const empty = tempDir(t, "temmo-codex-home-");
  const env = { PATH: "", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), CODEX_HOME: empty };
  const own = join(home, ".codex", "auth.json");
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(own, "{}");
  assert.equal(toolSources({ harness: "codex", root: empty }, env).codexAuth, own);
});

test("codexAuth prefers CODEX_HOME's login over HOME's", (t) => {
  const home = tempDir(t, "temmo-codex-user-");
  const codexHome = tempDir(t, "temmo-codex-home-");
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "auth.json"), "{}");
  writeFileSync(join(codexHome, "auth.json"), "{}");
  const env = { PATH: "", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), CODEX_HOME: codexHome };
  assert.equal(toolSources({ harness: "codex", root: codexHome }, env).codexAuth, join(codexHome, "auth.json"));
});

test("codexAuth is empty when neither CODEX_HOME nor HOME has a login", (t) => {
  const home = tempDir(t, "temmo-codex-user-");
  const empty = tempDir(t, "temmo-codex-home-");
  const env = { PATH: "", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), CODEX_HOME: empty };
  assert.equal(toolSources({ harness: "codex", root: empty }, env).codexAuth, "");
});
