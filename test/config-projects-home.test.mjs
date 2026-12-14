// The default bus URL comes from loadConfig unless a projects.json names the checkout. That file is read from the HOME in the
// env, so a test that reads the real home gets the machine's url (docs/harness2-v2.md step 2: npm test on an unchanged main
// failed the recorded verify this way). These tests pin both halves: a projects.json under HOME sets the url, and an empty HOME gives the default.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_URL, loadConfig } from "../lib/config.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = { TEMMO_PROJECT: "demo", TEMMO_PEER: "alice" };

test("a projects.json under HOME that names this checkout sets its bus url", (t) => {
  const HOME = tempDir(t, "temmo-home-");
  mkdirSync(path.join(HOME, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(HOME, ".config", "temmo", "projects.json"), JSON.stringify([{ root: ROOT, project: "demo", url: "http://host.example:8794" }]));
  assert.equal(loadConfig({ ...base, HOME }, { cwd: ROOT }).url, "http://host.example:8794");
});

test("with no projects.json under HOME, the checkout gets the default url whatever the machine maps", (t) => {
  const HOME = tempDir(t, "temmo-home-");
  assert.equal(loadConfig({ ...base, HOME }, { cwd: ROOT }).url, DEFAULT_URL);
});
