// A project's factory switch overrides defaults.json "factory", and the factory tick obeys it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { factoryOn, factorySwitch, setFactoryOn } from "../lib/factory-switch.ts";
import { factoryTick } from "../lib/factory-tick.ts";
import { tempDir } from "./helpers/tmp.mjs";

function setup(t, defaults) {
  const home = tempDir(t, "temmo-factory-switch-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), TEMMO_STATE_DIR: join(home, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  if (defaults) writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify(defaults));
  return { env, cfg: { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] } };
}

test("with no switch a project follows defaults.json factory", (t) => {
  assert.equal(factoryOn(setup(t, { factory: true }).cfg, setup(t, { factory: true }).env), true);
  const off = setup(t, { factory: false });
  assert.equal(factoryOn(off.cfg, off.env), false);
  const none = setup(t);
  assert.equal(factoryOn(none.cfg, none.env), false);
  assert.equal(factorySwitch(none.cfg), undefined);
});

test("a project's switch overrides the default either way", (t) => {
  const off = setup(t, { factory: false });
  setFactoryOn(off.cfg, true);
  assert.equal(factorySwitch(off.cfg), "on");
  assert.equal(factoryOn(off.cfg, off.env), true);
  const on = setup(t, { factory: true });
  setFactoryOn(on.cfg, false);
  assert.equal(readFileSync(join(on.env.TEMMO_STATE_DIR, "demo", "factory"), "utf8"), "off\n");
  assert.equal(factoryOn(on.cfg, on.env), false);
});

test("the factory tick skips a project whose switch is off, before any sweep or start", async (t) => {
  const { env, cfg } = setup(t, { factory: true });
  setFactoryOn(cfg, false);
  const fail = () => { throw new Error("must not be called"); };
  const lines = await factoryTick({ cfg, root: "/nonexistent", runner: { startPattern: fail }, env, run: fail, tasks: { list: fail } });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^skipped: factory is off/);
});
