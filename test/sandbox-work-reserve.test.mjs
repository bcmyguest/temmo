// A session opening a folder while a closing session's copy of it is still being deleted waits for the delete instead
// of uploading a clone the in-flight rm then wipes: the claim ledger holds the folder name reserved for the delete
// (releaseClaim), and the open waits for it (waitForWorkFree).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { createClaimLedger, waitForWorkFree } from "../lib/sandbox-claims.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { until } from "./helpers/sandbox-lab.mjs";

const OPENSHELL = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
chmodSync(OPENSHELL, 0o755);
const NAME = harnessSandboxName("claude", "demo");
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

// Wraps the fake openshell: an `rm` of a /sandbox/work folder marks FAKE_RM_STARTED, then holds that delete for
// FAKE_RM_HOLD_MS, so an open can enter the window a close leaves between dropping its claim and the delete landing.
// Only the first such rm is held; later ones run as they are.
const SLOW_RM = `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
const args = process.argv.slice(2);
const cmd = args.slice(args.indexOf("--") + 1);
const marker = process.env.FAKE_RM_STARTED;
if (args[0] === "sandbox" && args[1] === "exec" && cmd[0] === "rm" && cmd.some((a) => a.startsWith("/sandbox/work/")) && !existsSync(marker)) {
  appendFileSync(marker, "\\n");
  spawnSync("sleep", [String((Number(process.env.FAKE_RM_HOLD_MS) || 0) / 1000)]);
}
const out = spawnSync(process.env.REAL_FAKE_OPENSHELL, args, { stdio: "inherit", env: process.env });
process.exit(out.status ?? 1);
`;

function lab(t) {
  const home = tempDir(t, "temmo-work-reserve-");
  const root = path.join(home, "repo");
  mkdirSync(root);
  writeFileSync(path.join(root, "host.txt"), "host\n");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();
  git(root, "init", "--quiet", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  const wt = path.join(home, "wt-a");
  execFileSync("git", ["-C", root, "worktree", "add", "--quiet", "-b", "wt-a", wt]);
  // A second session on another folder keeps a claim, so the first close is not the last and deletes only its copy.
  const keeper = path.join(home, "keeper");
  mkdirSync(keeper);
  writeFileSync(path.join(keeper, "notes.txt"), "keeper\n");
  mkdirSync(path.join(home, ".claude"));
  writeFileSync(path.join(home, ".claude", ".credentials.json"), '{"claude":"x"}\n', { mode: 0o600 });
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const wrapper = path.join(home, "openshell-slow-rm.mjs");
  writeFileSync(wrapper, SLOW_RM, { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_OPENSHELL_BIN: OPENSHELL, REAL_FAKE_OPENSHELL: OPENSHELL, TEMMO_CLAUDE_BIN: claude,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
    FAKE_RM_STARTED: path.join(home, "rm-started"), FAKE_RM_HOLD_MS: "5000",
  };
  const logs = [];
  return {
    home, root, wt, keeper, env: { ...env, TEMMO_OPENSHELL_BIN: wrapper }, logs,
    log: (line) => logs.push(line),
    box: (...rest) => path.join(home, "sandboxes", NAME, ...rest),
  };
}

test("the ledger holds a folder name reserved for deletion until it is lifted", () => {
  const ledger = createClaimLedger();
  ledger.claim(NAME, "one", "wt-a");
  ledger.reserve(NAME, "wt-a");
  assert.equal(ledger.reserved(NAME, "wt-a"), true);
  assert.equal(ledger.reserved(NAME, "wt-b"), false);
  assert.equal(ledger.reserved("another-sandbox", "wt-a"), false);
  // A reservation is not ownership: workdirs stays what the live claims own.
  assert.deepEqual([...ledger.workdirs(NAME)], ["wt-a"]);
  ledger.unreserve(NAME, "wt-a");
  assert.equal(ledger.reserved(NAME, "wt-a"), false);
});

test("waitForWorkFree waits for the reservation to lift and gives up when the delete never ends", async () => {
  const ledger = createClaimLedger();
  ledger.reserve(NAME, "wt-a");
  await assert.rejects(waitForWorkFree({ ledger, name: NAME, work: "wt-a", waitMs: 100, pollMs: 10 }), /still being deleted/);
  ledger.unreserve(NAME, "wt-a");
  await waitForWorkFree({ ledger, name: NAME, work: "wt-a" });
});

test("an open during a close's copy delete waits for the delete and keeps its clone", async (t) => {
  const l = lab(t);
  const sandbox = createClaudeSandbox({ env: l.env });
  const open = (cwd) => sandbox.open({ project: "demo", cwd, home: l.home, log: l.log });
  const a = await open(l.wt);
  const keeper = await open(l.keeper);
  assert.ok(existsSync(l.box("work", "wt-a", ".git")), l.logs.join("\n"));
  const closing = a.close(l.log);
  await until(() => existsSync(l.env.FAKE_RM_STARTED), "the closing session's copy delete to start");
  // The delete is in flight: this open claims the folder and must wait for the delete instead of staging into it.
  const b = await open(l.wt);
  assert.equal(await closing, true, l.logs.join("\n"));
  assert.ok(existsSync(l.box("work", "wt-a", ".git")), `the delete wiped the clone the open uploaded: ${l.logs.join("\n")}`);
  writeFileSync(path.join(l.box("work", "wt-a", "b.txt")), "b\n");
  await b.close(l.log);
  assert.ok(existsSync(path.join(l.wt, "b.txt")), "the open's work landed on the host");
  await keeper.close(l.log);
});
