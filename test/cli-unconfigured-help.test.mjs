import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

// A new operator's first run: a scratch HOME, and neither TEMMO_PROJECT nor TEMMO_PEER set.
function freshRun(args) {
  const env = { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? "", HOME: tempDir({ after }, "temmo-fresh-home-") };
  const r = spawnSync(process.execPath, ["scripts/temmo.mjs", ...args], { cwd: root, env, encoding: "utf8" });
  assert.equal(r.error, undefined);
  return r;
}

test("before setup, an unknown command names itself and points at temmo help", () => {
  const r = freshRun(["bogus"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown command "bogus"/);
  assert.match(r.stderr, /temmo help/);
  assert.doesNotMatch(r.stdout + r.stderr, /disabled/);
});

test("before setup, <command> --help prints that command's usage with no project set", () => {
  const wait = freshRun(["wait", "--help"]);
  assert.equal(wait.status, 0);
  assert.match(wait.stdout, /^ {2}wait \[SECONDS\]/m);
  assert.doesNotMatch(wait.stdout + wait.stderr, /disabled/);

  const agents = freshRun(["agents", "--help"]);
  assert.equal(agents.status, 0);
  assert.match(agents.stdout, /^ {2}agents \[--all\]/m);
  assert.doesNotMatch(agents.stdout + agents.stderr, /disabled/);
});

test("temmo help says setup needs neither variable and the other commands need both", () => {
  const r = freshRun(["help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /setup needs neither TEMMO_PROJECT nor TEMMO_PEER/);
  assert.match(r.stdout, /Other commands require TEMMO_PROJECT and TEMMO_PEER/);
  assert.doesNotMatch(r.stdout, /^Required: TEMMO_PROJECT, TEMMO_PEER\./m);
});

test("a command that needs a project still says it is disabled before setup", () => {
  const r = freshRun(["peers"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /disabled: set TEMMO_PROJECT and TEMMO_PEER/);
});
