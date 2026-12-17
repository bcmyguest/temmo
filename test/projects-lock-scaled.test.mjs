import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

// On a loaded host a projects.json writer can hold the lock past the 2 s wait, and a concurrent create then fails with
// "busy" instead of "already exists" (team-editor.test.mjs, run 3 at load 24). Under npm test the wait scales like the
// other load-sensitive timeouts.
const projects = pathToFileURL(path.resolve(import.meta.dirname, "..", "lib", "catalog", "projects.ts")).href;

function update(env, scale) {
  return promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    const { updateProjects } = await import(${JSON.stringify(projects)});
    try { console.log(updateProjects(${JSON.stringify(env)}, () => ({ projects: [], result: "saved" }))); }
    catch (error) { console.log(error.message); }
  `], { env: { ...process.env, ...env, TEMMO_TEST_TIMEOUT_SCALE: scale } }).then((out) => out.stdout.trim());
}

test("the projects.json lock waits TEMMO_TEST_TIMEOUT_SCALE times longer for a writer that holds it", async (t) => {
  const home = tempDir(t, "temmo-projects-lock-");
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  const lock = path.join(home, ".config", "temmo", "projects.json.lock");
  mkdirSync(lock, { recursive: true });
  const waiting = update(env, "3");
  setTimeout(() => rmSync(lock, { recursive: true, force: true }), 3000);
  assert.equal(await waiting, "saved");
});

test("without the scale the lock still gives up after its default wait", async (t) => {
  const home = tempDir(t, "temmo-projects-lock-");
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  mkdirSync(path.join(home, ".config", "temmo", "projects.json.lock"), { recursive: true });
  assert.match(await update(env, ""), /projects.json is busy/);
});
