import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir } from "./helpers/tmp.mjs";
import { runCli } from "../lib/cli.ts";

// Before setup: no TEMMO_PROJECT or TEMMO_PEER, and an empty scratch HOME, so no config is loaded.
function run(t, argv) {
  const home = tempDir(t, "temmo-home-");
  const out = [];
  const err = [];
  return runCli(argv, { env: { HOME: home, PATH: process.env.PATH }, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } })
    .then((code) => ({ code, out: out.join(""), err: err.join("") }));
}

test("before setup an unknown command names itself and points at temmo help", async (t) => {
  const result = await run(t, ["bogus-command"]);
  assert.equal(result.code, 1);
  assert.equal(result.err, 'temmo: unknown command "bogus-command"; run temmo help for the commands\n');
  assert.equal(result.out, "");
});

test("before setup <command> --help prints that command's usage with no project set", async (t) => {
  for (const cmd of ["peers", "send", "inbox", "wait", "agents", "pattern", "team", "setup"]) {
    const result = await run(t, [cmd, "--help"]);
    assert.equal(result.code, 0, cmd);
    assert.match(result.out, new RegExp(`^  ${cmd}`, "m"), cmd);
    assert.doesNotMatch(result.out, /disabled|Unknown option/, cmd);
    assert.equal(result.err, "", cmd);
  }
});

test("before setup a command's --help lists every usage entry for it", async (t) => {
  const result = await run(t, ["wait", "-h"]);
  assert.equal(result.code, 0);
  assert.match(result.out, /^ {2}wait \[SECONDS\]/m);
  assert.match(result.out, /^ {2}wait idle:/m);
  assert.match(result.out, /^ {2}wait reply:/m);
});

test("a --help after -- is an argument for the command, not a request for help", async (t) => {
  const result = await run(t, ["job", "run", "--", "node", "--help"]);
  assert.doesNotMatch(result.out, /^usage: temmo/m);
  assert.doesNotMatch(result.out, /^ {2}job run/m);
});

test("before setup a --help after -- does not turn a config command into its usage", async (t) => {
  const result = await run(t, ["send", "alice", "--", "--help"]);
  assert.equal(result.code, 2);
  assert.equal(result.out, "");
  assert.match(result.err, /^temmo: disabled: /);
});

test("before setup a known command that needs the config still says it is disabled", async (t) => {
  const result = await run(t, ["peers"]);
  assert.equal(result.code, 2);
  assert.match(result.err, /^temmo: disabled: /);
});

test("temmo help says setup writes the config and needs neither variable", async (t) => {
  const result = await run(t, ["help"]);
  assert.equal(result.code, 0);
  assert.match(result.out, /Setup writes the config and needs neither variable\. Every other command needs\nTEMMO_PROJECT and TEMMO_PEER\./);
  for (const line of result.out.slice(result.out.indexOf("Setup writes")).split("\n")) assert.ok(line.length <= 100, line);
});
