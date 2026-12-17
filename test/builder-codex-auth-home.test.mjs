// The codex auth fallback reads the HOME it is given, not the operator's os.homedir().
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { toolSources } from "../lib/builder.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("codexAuth falls back to the HOME it is given, not os.homedir()", async (t) => {
  const home = tempDir(t, "temmo-codex-auth-home-");
  const noLogin = tempDir(t, "temmo-codex-auth-nologin-");
  const login = path.join(home, ".codex", "auth.json");
  mkdirSync(path.dirname(login), { recursive: true });
  writeFileSync(login, "{}");
  // CODEX_HOME has no login, so the fallback to the env's HOME is the only way to find one.
  const src = toolSources({ harness: "codex", root: noLogin }, { PATH: "", HOME: home, CODEX_HOME: noLogin });
  assert.equal(src.codexAuth, login);
});

test("codexAuth is empty when neither CODEX_HOME nor the env's HOME has a login", async (t) => {
  const home = tempDir(t, "temmo-codex-auth-empty-");
  const src = toolSources({ harness: "codex", root: home }, { PATH: "", HOME: home, CODEX_HOME: home });
  assert.equal(src.codexAuth, "");
});

test("codexAuth prefers CODEX_HOME's login over the HOME fallback", async (t) => {
  const home = tempDir(t, "temmo-codex-auth-prefer-");
  const codexHome = tempDir(t, "temmo-codex-auth-own-");
  const own = path.join(codexHome, "auth.json");
  writeFileSync(own, "{}");
  const src = toolSources({ harness: "codex", root: codexHome }, { PATH: "", HOME: home, CODEX_HOME: codexHome });
  assert.equal(src.codexAuth, own);
});
