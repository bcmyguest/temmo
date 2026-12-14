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
  for (const cmd of ["peers", "send", "inbox", "wait"]) {
    const result = await run(t, [cmd, "--help"]);
    assert.equal(result.code, 0, cmd);
    assert.match(result.out, new RegExp(`^  ${cmd}`, "m"), cmd);
    assert.equal(result.err, "", cmd);
  }
});

test("before setup a known command that needs the config still says it is disabled", async (t) => {
  const result = await run(t, ["peers"]);
  assert.equal(result.code, 2);
  assert.match(result.err, /^temmo: disabled: /);
});

test("temmo help says setup needs neither variable", async (t) => {
  const result = await run(t, ["help"]);
  assert.equal(result.code, 0);
  assert.match(result.out, /Required for every command but setup, which needs neither: TEMMO_PROJECT, TEMMO_PEER\./);
});
