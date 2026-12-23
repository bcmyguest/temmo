// A sandbox the gateway left in phase Error: the next use stops and starts it, a failed restart names the way out, and
// neither path nor a last close deletes a sandbox whose work has not landed on the host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import cursorAdapter, { sandboxName } from "../runner/adapters/cursor.mjs";
import { ensureSandbox, harnessSandboxName, sandboxLabels } from "../lib/sandbox.ts";
import { sweepOrphanSandboxes } from "../lib/sandbox-sweep.ts";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
const CURSOR = fileURLToPath(new URL("./helpers/fake-cursor-agent.mjs", import.meta.url));
const BOX = harnessSandboxName("claude", "demo");
const LABELS = sandboxLabels({ project: "demo", kind: "session", owner: "claude-demo" });
// openshell 0.1.9 around the shared fake: `start` refuses phase Error, `stop` clears it, and nothing runs in an errored sandbox.
const OPENSHELL = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.FAKE_OPENSHELL_STATE, "utf8"));
const verb = args[1];
const box = state.sandboxes.find((s) => args.includes(s.name));
const refuse = (why) => { appendFileSync(process.env.FAKE_OPENSHELL_LOG, JSON.stringify(args) + "\\n"); process.stderr.write(why + "\\n"); process.exit(1); };
if (verb === "stop") {
  appendFileSync(process.env.FAKE_OPENSHELL_LOG, JSON.stringify(args) + "\\n");
  if (!state.stuck) box.phase = "Stopped";
  writeFileSync(process.env.FAKE_OPENSHELL_STATE, JSON.stringify(state));
  process.exit(0);
}
if (box?.phase === "Error" && verb === "start") refuse("sandbox is in phase Error; it cannot be started");
if (box?.phase === "Error" && ["exec", "upload", "download"].includes(verb)) refuse("sandbox '" + box.name + "' is not ready (phase: Error); wait for it to\\n  reach Ready state");
process.exit(spawnSync(process.execPath, [${JSON.stringify(FAKE)}, ...args], { stdio: "inherit" }).status ?? 1);
`;

function lab(t, { phase = "Error", stuck = false } = {}) {
  const home = tempDir(t, "temmo-sandbox-error-");
  const root = path.join(home, "repo");
  mkdirSync(root);
  writeFileSync(path.join(root, "host.txt"), "host\n");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
  git(root, "init", "--quiet", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".claude"));
  writeFileSync(path.join(home, ".claude", ".credentials.json"), '{"claude":"x"}\n', { mode: 0o600 });
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const openshell = path.join(home, "openshell.mjs");
  writeFileSync(openshell, OPENSHELL);
  chmodSync(openshell, 0o755);
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_OPENSHELL_BIN: openshell, TEMMO_CLAUDE_BIN: claude,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  const state = (next) => writeFileSync(env.FAKE_OPENSHELL_STATE, JSON.stringify(next));
  state({ stuck, sandboxes: phase ? [{ name: BOX, phase, labels: LABELS }] : [] });
  const read = () => JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8"));
  const calls = () => (existsSync(env.FAKE_OPENSHELL_LOG) ? readFileSync(env.FAKE_OPENSHELL_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const verbs = () => calls().map((c) => c.slice(0, 2).join(" "));
  const setPhase = (value) => { const s = read(); s.sandboxes[0].phase = value; state(s); };
  return { home, root, env, git, read, verbs, setPhase, work: path.join(home, "sandboxes", BOX, "work"), logs: [] };
}

const open = (l, cwd = l.root, id = "claude#1") => createClaudeSandbox({ env: l.env }).open({ project: "demo", cwd, home: l.home, id, log: (m) => l.logs.push(m) });
const names = (l) => l.read().sandboxes.map((s) => s.name);

test("ensureSandbox stops and starts a sandbox in Error, and keeps it", async (t) => {
  const l = lab(t);
  assert.equal(await ensureSandbox({ openshell: l.env.TEMMO_OPENSHELL_BIN, env: l.env, name: BOX }), BOX);
  assert.deepEqual(l.verbs(), ["sandbox list", "sandbox stop", "sandbox start"]);
  assert.equal(l.read().sandboxes[0].phase, "Ready");
});

test("a sandbox that stays in Error fails the open in plain words and is not deleted", async (t) => {
  const l = lab(t, { stuck: true });
  await assert.rejects(open(l), (error) => {
    assert.match(error.message, new RegExp(`sandbox ${BOX} is in an error state and could not be restarted`));
    assert.match(error.message, /Its files are kept/);
    return true;
  });
  assert.deepEqual(names(l), [BOX]);
  assert.ok(!l.verbs().includes("sandbox delete"));
});

test("the last close keeps the sandbox when its work could not land", async (t) => {
  const l = lab(t, { phase: null });
  const box = await open(l);
  writeFileSync(path.join(l.work, "repo", "new.txt"), "unlanded\n");
  l.setPhase("Error");
  assert.equal(await box.close((m) => l.logs.push(m)), false);
  assert.deepEqual(names(l), [BOX]);
  assert.match(l.logs.join("\n"), new RegExp(`kept sandbox ${BOX}: this session's work did not land`));
});

test("the last close keeps a sandbox that holds another session's unlanded copy, and deletes it once nothing is left", async (t) => {
  const l = lab(t, { phase: null });
  const box = await open(l);
  const other = path.join(l.work, "earlier");
  execFileSync("git", ["clone", "--quiet", l.root, other]);
  writeFileSync(path.join(other, "only-here.txt"), "work\n");
  assert.equal(await box.close((m) => l.logs.push(m)), true);
  assert.deepEqual(names(l), [BOX], l.logs.join("\n"));
  assert.match(l.logs.join("\n"), /kept sandbox .*earlier/);

  l.git(other, "clean", "-fdq");
  const again = await open(l);
  assert.equal(await again.close((m) => l.logs.push(m)), true);
  assert.deepEqual(names(l), [], l.logs.join("\n"));
});

test("a Cursor close keeps the sandbox while another copy in it is unlanded, and deletes it once that copy is clean", async (t) => {
  const l = lab(t, { phase: null });
  const name = sandboxName("demo");
  const tree = path.join(l.home, "cursor-tree");
  mkdirSync(tree);
  for (const bin of ["cursor-agent", "node"]) writeFileSync(path.join(tree, bin), "#!/bin/sh\nexit 0\n");
  const env = { ...l.env, TEMMO_CURSOR_BIN: CURSOR, FAKE_SANDBOX_CURSOR_BIN: CURSOR, TEMMO_CURSOR_TREE: tree, FAKE_CURSOR_LOG: path.join(l.home, "cursor.log") };
  const ctx = { emit() {}, log: (m) => l.logs.push(m), signal: new AbortController().signal };
  const start = () => cursorAdapter({ env }).open({ project: "demo", cwd: l.root, place: "openshell", permissionMode: "full-access", permission: { force: true }, env }, ctx);
  const other = path.join(l.home, "sandboxes", name, "work", "earlier");
  const first = await start();
  execFileSync("git", ["clone", "--quiet", l.root, other]);
  writeFileSync(path.join(other, "only-here.txt"), "work\n");
  await first.close();
  assert.deepEqual(names(l), [name], l.logs.join("\n"));
  l.git(other, "clean", "-fdq");
  await (await start()).close();
  assert.deepEqual(names(l), [], l.logs.join("\n"));
});

test("a runner start reports an errored sandbox in one plain line", async (t) => {
  const l = lab(t);
  await createClaudeSandbox({ env: l.env }).reapplyPolicy(["demo"], (m) => l.logs.push(m));
  assert.equal(l.logs.length, 1);
  assert.match(l.logs[0], new RegExp(`sandbox ${BOX} is in an error state`));
  assert.match(l.logs[0], /files are kept/);
  assert.ok(!l.logs[0].includes("\n"));
  assert.deepEqual(names(l), [BOX]);
});

// aic-cl-ai-collab on 2026-12-23: a git worktree whose own repository was deleted, with a file in no host commit.
test("no path deletes a restarted sandbox holding a worktree whose repository is gone and a file the host lacks", async (t) => {
  const l = lab(t);
  const parent = path.join(l.work, "team-gone");
  const orphan = path.join(l.work, "home-wt");
  execFileSync("git", ["clone", "--quiet", l.root, parent]);
  l.git(parent, "worktree", "add", "--quiet", orphan);
  rmSync(parent, { recursive: true });
  const file = path.join(orphan, "only-here.test.mjs");
  writeFileSync(file, "unlanded\n");
  const kept = (after) => {
    assert.deepEqual(names(l), [BOX], `the sandbox after ${after}:\n${l.logs.join("\n")}`);
    assert.equal(readFileSync(file, "utf8"), "unlanded\n", `the file after ${after}`);
  };

  const box = await open(l);
  assert.equal(l.read().sandboxes[0].phase, "Ready");
  kept("the restart");
  await box.close((m) => l.logs.push(m));
  kept("the last close");
  await createClaudeSandbox({ env: l.env }).reapplyPolicy(["demo"], (m) => l.logs.push(m));
  kept("a runner start");
  const sweep = await sweepOrphanSandboxes({ openshell: l.env.TEMMO_OPENSHELL_BIN, env: l.env, live: { builder: () => false, project: () => false }, log: (m) => l.logs.push(m) });
  assert.deepEqual(sweep.destroyed, []);
  kept("the hourly sweep");
  assert.match(l.logs.join("\n"), /home-wt \(git status failed\)/);
  assert.ok(!l.verbs().includes("sandbox delete"));
});

test("the hourly sweep keeps a sandbox whose copy holds a commit the host lacks, on any branch or in a stash", async (t) => {
  const l = lab(t, { phase: null });
  const box = await open(l);
  const copy = path.join(l.work, "earlier");
  execFileSync("git", ["clone", "--quiet", l.root, copy]);
  writeFileSync(path.join(copy, "hold.txt"), "keeps the sandbox past the close\n");
  await box.close((m) => l.logs.push(m));
  const sweep = () => sweepOrphanSandboxes({ openshell: l.env.TEMMO_OPENSHELL_BIN, env: l.env, live: { builder: () => false, project: () => false }, log: (m) => l.logs.push(m) });
  const cases = {
    "the checked-out branch": () => l.git(copy, "commit", "--quiet", "--allow-empty", "-m", "unlanded"),
    "another branch": () => { l.git(copy, "checkout", "--quiet", "-b", "side"); l.git(copy, "commit", "--quiet", "--allow-empty", "-m", "unlanded"); l.git(copy, "checkout", "--quiet", "main"); },
    "a stash": () => { writeFileSync(path.join(copy, "host.txt"), "changed\n"); l.git(copy, "stash", "--quiet"); },
  };
  for (const [where, prepare] of Object.entries(cases)) {
    rmSync(copy, { recursive: true });
    execFileSync("git", ["clone", "--quiet", l.root, copy]);
    prepare();
    assert.equal(l.git(copy, "status", "--porcelain"), "", `${where}: the copy looks clean`);
    assert.deepEqual((await sweep()).kept, [BOX], `${where}: ${l.logs.at(-1)}`);
  }
  rmSync(copy, { recursive: true });
  execFileSync("git", ["clone", "--quiet", l.root, copy]);
  assert.deepEqual((await sweep()).destroyed, [BOX], "a copy the host has in full lets the sandbox go");
});
