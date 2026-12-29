// Setup writes a runner unit only where there is none, so deploy and setup print the command one with the old KillMode needs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runnerUnitNote } from "../lib/deploy-tree.ts";
import { runnerUnit } from "../lib/setup-services.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const TEMPLATE = readFileSync(new URL("../deploy/temmo-runner.service", import.meta.url), "utf8");

function host(unit) {
  const home = tempDir(fileEnd, "temmo unit note-");
  const units = path.join(home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  if (unit) writeFileSync(path.join(units, "temmo-runner.service"), unit);
  return { HOME: home, PATH: process.env.PATH };
}

test("a unit from the shipped template or from setup needs nothing, nor does a host with no runner", () => {
  assert.equal(runnerUnitNote(host(TEMPLATE)), "");
  assert.equal(runnerUnitNote(host(runnerUnit("/opt/temmo", host()))), "");
  assert.equal(runnerUnitNote(host()), "");
});

test("an old unit, or one with no KillMode, gets a command that settles it", () => {
  for (const unit of [TEMPLATE.replace("KillMode=mixed", "KillMode=control-group"), TEMPLATE.replace("KillMode=mixed\n", "")]) {
    const env = host(unit);
    const [, command, reload] = /run once: (.*) && (systemctl .*)$/.exec(runnerUnitNote(env));
    assert.equal(reload, "systemctl --user daemon-reload");
    execFileSync("sh", ["-c", command]);
    assert.equal(runnerUnitNote(env), "");
  }
});
