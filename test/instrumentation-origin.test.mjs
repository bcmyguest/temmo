import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ui } from "../web/server/instance.js";
import { tempDir } from "./helpers/tmp.mjs";

const ORIGIN = "https://phone-host.tailnet.ts.net";

// ui() reads the real process env, so the test owns it: scratch HOME, no XDG override, and everything restored
// after. The stub stands in for web/server/ui.ts, and a fake lib/ui-origin beside it stands in for the compiled
// lib, reading the stored origin the way lib/ui-origin.ts does.
async function withServerEnv(t, home, fn) {
  const keys = ["TEMMO_UI_ORIGIN", "TEMMO_UI_SERVER", "HOME", "XDG_CONFIG_HOME"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.TEMMO_UI_ORIGIN;
  process.env.TEMMO_UI_SERVER = path.join(home, "web", "server", "ui.mjs");
  t.after(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  await fn();
}

/** A scratch tree: defaults.json under HOME, a stub server at web/server/ui.mjs, and a fake lib unless noLib. */
function scratch(t, defaults, { noLib = false } = {}) {
  const home = tempDir(t, "temmo-instrumentation-");
  const dir = path.join(home, ".config", "temmo");
  mkdirSync(dir, { recursive: true });
  if (defaults !== undefined) writeFileSync(path.join(dir, "defaults.json"), JSON.stringify(defaults));
  mkdirSync(path.join(home, "web", "server"), { recursive: true });
  writeFileSync(path.join(home, "web", "server", "ui.mjs"), "export async function ui() { return null; }\n");
  if (!noLib) {
    mkdirSync(path.join(home, "lib"), { recursive: true });
    writeFileSync(path.join(home, "lib", "ui-origin.mjs"), [
      'import { readFileSync } from "node:fs";',
      'import path from "node:path";',
      "export function uiOriginSetting() {",
      '  try { return JSON.parse(readFileSync(path.join(process.env.HOME, ".config", "temmo", "defaults.json"), "utf8")).uiOrigin; }',
      "  catch { return \"\"; }",
      "}",
      "",
    ].join("\n"));
  }
  return home;
}

test("ui resolves the stored uiOrigin into TEMMO_UI_ORIGIN before the server loads", async (t) => {
  const home = scratch(t, { uiOrigin: ORIGIN, url: "http://127.0.0.1:8794" });
  await withServerEnv(t, home, async () => {
    assert.equal(await ui(), null);
    assert.equal(process.env.TEMMO_UI_ORIGIN, ORIGIN);
  });
});

test("ui keeps TEMMO_UI_ORIGIN when an environment value is already set", async (t) => {
  const home = scratch(t, { uiOrigin: ORIGIN });
  await withServerEnv(t, home, async () => {
    process.env.TEMMO_UI_ORIGIN = "https://other.tailnet.ts.net";
    await ui();
    assert.equal(process.env.TEMMO_UI_ORIGIN, "https://other.tailnet.ts.net");
  });
});

test("ui leaves the env alone when nothing is stored", async (t) => {
  const home = scratch(t, undefined);
  await withServerEnv(t, home, async () => {
    await ui();
    assert.equal(process.env.TEMMO_UI_ORIGIN, undefined);
  });
});

test("ui logs one line saying why when the stored origin cannot be read, and starts anyway", async (t) => {
  const home = scratch(t, { uiOrigin: ORIGIN }, { noLib: true });
  await withServerEnv(t, home, async () => {
    const lines = [];
    const original = console.error;
    console.error = (...args) => { lines.push(args.join(" ")); };
    try {
      assert.equal(await ui(), null);
    } finally {
      console.error = original;
    }
    assert.equal(lines.length, 1);
    assert.match(lines[0], /could not read the stored phone origin/);
    assert.match(lines[0], /ui-origin\.mjs/);
  });
});

test("the origin module's extension follows TEMMO_UI_SERVER: a .ts server loads lib/ui-origin.ts", async (t) => {
  const home = scratch(t, { uiOrigin: ORIGIN });
  writeFileSync(path.join(home, "web", "server", "ui.ts"), "export async function ui() { return null; }\n");
  const mjs = path.join(home, "lib", "ui-origin.mjs");
  writeFileSync(path.join(home, "lib", "ui-origin.ts"), readFileSync(mjs, "utf8"));
  await withServerEnv(t, home, async () => {
    process.env.TEMMO_UI_SERVER = path.join(home, "web", "server", "ui.ts");
    await ui();
    assert.equal(process.env.TEMMO_UI_ORIGIN, ORIGIN);
  });
});
