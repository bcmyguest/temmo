// The Home card refresh runs git once per changed checkout, whatever the number of sessions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { sessionLabel } from "../lib/config.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { findExecutable } from "../lib/sessions/scope.ts";
import { createSessionCardWork } from "../web/server/session-card-work.ts";
import { tempDir } from "./helpers/tmp.mjs";

const SESSIONS = 200;
const git = findExecutable("git", process.env.PATH);
const run = (cwd, ...args) => assert.equal(spawnSync(git, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", cwd, ...args]).status, 0);

async function until(check, what) {
  const end = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting for " + what);
    await sleep(20);
  }
}

async function setup(t, base) {
  const home = tempDir(t, "temmo-card-git-");
  const root = join(home, "repo");
  const bin = join(home, "bin");
  const log = join(home, "git.log");
  mkdirSync(root);
  mkdirSync(bin);
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$1" >> '${log}'\nexec '${git}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  run(root, "init", "-q", "-b", base);
  run(root, "commit", "-q", "--allow-empty", "-m", "base");
  writeFileSync(join(root, "a.txt"), "one\n");
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: bin + delimiter + process.env.PATH };
  const project = { cfg: { project: "demo", peers: [], stateDir: join(home, "state") } };
  const cards = await Promise.all(Array.from({ length: SESSIONS }, async (_, i) => {
    const id = "session-" + i;
    await recordSession({ ...project.cfg, peer: "claude", session: sessionLabel(id) }, { id, cwd: root, harness: "claude", event: "SessionStart" });
    return { id: "claude#" + sessionLabel(id) };
  }));
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { env, project, cards, calls };
}

test("200 sessions in one checkout cost one git pass, then none while it is unchanged", async t => {
  const { env, project, cards, calls } = await setup(t, "main");
  let pushes = 0;
  const work = createSessionCardWork({ env, broadcast: () => { pushes += 1; } });
  work.refresh(project, []);
  await until(() => pushes >= 1, "the first totals");
  const first = calls().length;
  assert.equal(calls().filter(name => name === "diff").length, 1);
  assert.ok(work.decorate(project, cards).every(card => card.work.files === 1 && card.work.insertions === 1));
  for (let i = 0; i < 5; i++) { work.refresh(project, []); await sleep(50); }
  assert.equal(calls().length, first);
  assert.equal(pushes, 1);
});

test("a checkout git cannot compare is not retried on every tick", async t => {
  const { env, project, cards, calls } = await setup(t, "elsewhere");
  const work = createSessionCardWork({ env, broadcast: () => assert.fail("no totals to push") });
  work.refresh(project, []);
  await until(() => calls().length >= 2, "both bases to be tried");
  for (let i = 0; i < 5; i++) { work.refresh(project, []); await sleep(50); }
  assert.equal(calls().length, 2);
  assert.equal(work.decorate(project, cards)[0].work, undefined);
});
