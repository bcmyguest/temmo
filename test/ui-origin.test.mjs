import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isValidUiOrigin, uiOriginSetting } from "../lib/ui-origin.ts";
import { tempDir } from "./helpers/tmp.mjs";

// The scratch HOME the setting resolves from; defaults.json lives where configDir(env) puts it. PATH points
// at an empty directory inside the scratch folder, never /bin, so no test can reach a program outside scratch.
function scratch() {
  const home = tempDir({ after }, "temmo-ui-origin-");
  const emptyBin = path.join(home, "empty-bin");
  mkdirSync(emptyBin);
  return { home, env: { HOME: home, PATH: emptyBin }, file: path.join(home, ".config", "temmo", "defaults.json") };
}

function store(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

test("isValidUiOrigin accepts one HTTPS origin and nothing else", () => {
  assert.equal(isValidUiOrigin("https://host.tailnet.ts.net"), true);
  assert.equal(isValidUiOrigin("https://host.tailnet.ts.net/"), false);
  assert.equal(isValidUiOrigin("http://host.tailnet.ts.net"), false);
  assert.equal(isValidUiOrigin("https://host.tailnet.ts.net/path"), false);
  assert.equal(isValidUiOrigin("not a url"), false);
  assert.equal(isValidUiOrigin(""), false);
  assert.equal(isValidUiOrigin(undefined), false);
  assert.equal(isValidUiOrigin(42), false);
});

test("uiOriginSetting prefers TEMMO_UI_ORIGIN, then a valid defaults.json uiOrigin", () => {
  const { env, file } = scratch();
  assert.equal(uiOriginSetting(env), "");
  store(file, { url: "http://127.0.0.1:8794", uiOrigin: "https://host.tailnet.ts.net" });
  assert.equal(uiOriginSetting(env), "https://host.tailnet.ts.net");
  assert.equal(uiOriginSetting({ ...env, TEMMO_UI_ORIGIN: "https://other.tailnet.ts.net" }), "https://other.tailnet.ts.net");
  store(file, { uiOrigin: "http://insecure.example" });
  assert.equal(uiOriginSetting(env), "");
  store(file, { uiOrigin: "https://host.tailnet.ts.net/" });
  assert.equal(uiOriginSetting(env), "");
});

test("uiOriginSetting survives a missing, corrupt or non-object defaults.json", () => {
  const { env, file } = scratch();
  assert.equal(uiOriginSetting(env), "");
  store(file, "not json");
  assert.equal(uiOriginSetting(env), "");
  store(file, [1, 2, 3]);
  assert.equal(uiOriginSetting(env), "");
  assert.equal(uiOriginSetting({ ...env, TEMMO_UI_ORIGIN: "https://host.tailnet.ts.net" }), "https://host.tailnet.ts.net");
});
