import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { uploadIncludedFiles } from "../lib/builder/stage.ts";
import { INCLUDE_FILE } from "../lib/worktree-include.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
}

function repo(t, include) {
  const root = tempDir(t, "temmo-wtinclude-builder-");
  git(root, "init", "--quiet", "--template=", "-b", "main");
  writeFileSync(path.join(root, ".gitignore"), ".env\nconfig/local/\n");
  if (include) writeFileSync(path.join(root, INCLUDE_FILE), ".env\nconfig/local/\n");
  writeFileSync(path.join(root, "README.md"), "tracked\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  writeFileSync(path.join(root, ".env"), "SECRET=hunter2\n");
  mkdirSync(path.join(root, "config", "local"), { recursive: true });
  writeFileSync(path.join(root, "config", "local", "db.json"), "{\"password\":\"hunter2\"}\n");
  return root;
}

function fakeEnv(home) {
  chmodSync(OPENSHELL, 0o755);
  return { ...process.env, FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_OPENSHELL_LOG: path.join(home, "openshell.log") };
}

test("builder upload copies each included file into the workdir, nested paths too, and never puts its contents in argv", async (t) => {
  const home = tempDir(t, "temmo-wtinclude-home-");
  const root = repo(t, true);
  const env = fakeEnv(home);
  const lines = [];
  const files = await uploadIncludedFiles({ openshell: OPENSHELL, env, sandbox: "sb1", root, workdir: "/sandbox/work/wt", log: (line) => lines.push(line) });
  assert.deepEqual(files, [".env", "config/local/db.json"]);
  const sandboxRoot = path.join(home, "sandboxes", "sb1");
  assert.equal(readFileSync(path.join(sandboxRoot, "work", "wt", ".env"), "utf8"), "SECRET=hunter2\n");
  assert.equal(readFileSync(path.join(sandboxRoot, "work", "wt", "config", "local", "db.json"), "utf8"), "{\"password\":\"hunter2\"}\n");
  assert.match(lines.join("\n"), /2 file\(s\) from .worktreeinclude uploaded/);
  const argv = existsSync(env.FAKE_OPENSHELL_LOG) ? readFileSync(env.FAKE_OPENSHELL_LOG, "utf8") : "";
  assert.ok(argv.includes('"upload"'), "the files went up through sandbox upload");
  assert.equal(argv.includes("hunter2"), false, "no secret value appears in any openshell argv");
  assert.equal(argv.includes("SECRET="), false);
});

test("builder upload does nothing without a .worktreeinclude", async (t) => {
  const home = tempDir(t, "temmo-wtinclude-none-");
  const root = repo(t, false);
  const env = fakeEnv(home);
  const lines = [];
  assert.deepEqual(await uploadIncludedFiles({ openshell: OPENSHELL, env, sandbox: "sb2", root, workdir: "/sandbox/work/wt", log: (line) => lines.push(line) }), []);
  assert.deepEqual(lines, []);
  assert.equal(existsSync(path.join(home, "openshell.log")), false, "no openshell call at all");
});
