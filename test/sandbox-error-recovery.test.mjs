// A sandbox the gateway left in phase Error: the next use stops and starts it, a failed restart names the way out, and
// neither path nor a last close deletes a sandbox whose work has not landed on the host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import cursorAdapter, { sandboxName } from "../runner/adapters/cursor.mjs";
import { ensureSandbox, harnessSandboxName, sandboxLabels } from "../lib/sandbox.ts";
import { makeExec, unclaimedWork } from "../lib/sandbox-claims.ts";
import { builderPaths, builderSandbox } from "../lib/builder/state.ts";
import { sweepOrphanSandboxes } from "../lib/sandbox-sweep.ts";
import { findExecutable } from "../lib/sessions/scope.ts";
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
const sweepAll = (l) => sweepOrphanSandboxes({ openshell: l.env.TEMMO_OPENSHELL_BIN, env: l.env, live: { builder: () => false, project: () => false }, log: (m) => l.logs.push(m) });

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
  const sweep = await sweepAll(l);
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
  const sweep = () => sweepAll(l);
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

const OWN_WORK = {
  "a side branch": (l, own) => { l.git(own, "checkout", "--quiet", "-b", "side"); l.git(own, "commit", "--quiet", "--allow-empty", "-m", "side"); l.git(own, "checkout", "--quiet", "main"); return [/branch side/, l.git(own, "rev-parse", "side")]; },
  "a stash": (l, own) => { writeFileSync(path.join(own, "host.txt"), "stashed\n"); l.git(own, "stash", "--quiet"); return [/stash/, l.git(own, "rev-parse", "refs/stash")]; },
};

for (const [what, prepare] of Object.entries(OWN_WORK)) test(`the last close lands the session's work and still keeps its own copy for ${what}, tells the operator, and the next open does not overwrite it`, async (t) => {
  const l = lab(t, { phase: null });
  const own = path.join(l.work, "repo");
  const told = [];
  const box = await open(l);
  const [reason, sha] = prepare(l, own);
  writeFileSync(path.join(own, "loose.txt"), "lands\n");
  assert.equal(await box.close((m) => l.logs.push(m), { tell: (m) => told.push(m) }), true);
  assert.ok(existsSync(path.join(l.root, "loose.txt")), "the checked-out work landed");
  assert.deepEqual(names(l), [BOX], l.logs.join("\n"));
  assert.equal(l.git(own, "cat-file", "-t", sha), "commit");
  assert.equal(told.length, 1);
  for (const part of [BOX, "/sandbox/work/repo", reason]) assert.match(told[0], new RegExp(part));

  const again = await open(l, l.root, "claude#2");
  const aside = readdirSync(l.work).filter((name) => name.startsWith("repo.kept-"));
  assert.equal(aside.length, 1, l.logs.join("\n"));
  assert.equal(l.git(path.join(l.work, aside[0]), "cat-file", "-t", sha), "commit");
  await again.close((m) => l.logs.push(m));
  assert.deepEqual(names(l), [BOX]);
  l.git(l.root, "fetch", "--quiet", path.join(l.work, aside[0]), sha);
  l.git(path.join(l.work, aside[0]), "clean", "-fdq");
  assert.deepEqual((await sweepAll(l)).destroyed, [BOX], l.logs.at(-1));
});

test("a close that is not the last keeps the session's own copy while a side branch in it is unlanded", async (t) => {
  const l = lab(t, { phase: null });
  const other = path.join(l.home, "wt-b");
  l.git(l.root, "worktree", "add", "--quiet", "-b", "b", other);
  const sandbox = createClaudeSandbox({ env: l.env });
  const start = (cwd) => sandbox.open({ project: "demo", cwd, home: l.home, log: (m) => l.logs.push(m) });
  const [a, b] = [await start(l.root), await start(other)];
  const told = [];
  OWN_WORK["a side branch"](l, path.join(l.work, "repo"));
  assert.equal(await a.close((m) => l.logs.push(m), { tell: (m) => told.push(m) }), true);
  assert.ok(existsSync(path.join(l.work, "repo", ".git")), l.logs.join("\n"));
  assert.match(told.join(), /\/sandbox\/work\/repo.*branch side/);
  await b.close((m) => l.logs.push(m));
  assert.deepEqual(names(l), [BOX]);
});

// Each case but the first two holds something the host lacks in a copy git status calls clean.
test("the listing finds work that a clean status hides, whatever the folder is called", async (t) => {
  const l = lab(t, { phase: null });
  await (await open(l)).close(() => {}, { keepWork: true });
  const work = path.join(l.home, "sandboxes", BOX, "work");
  rmSync(work, { recursive: true, force: true });
  const commit = (d) => { l.git(d, "commit", "--quiet", "--allow-empty", "-m", "only here"); return l.git(d, "rev-parse", "HEAD"); };
  const edit = (d, text) => { writeFileSync(path.join(d, "host.txt"), text); l.git(d, "stash", "--quiet"); };
  const cases = {
    landed: [() => {}, ""],
    "linked-inside": [(d) => l.git(d, "worktree", "add", "--quiet", "--detach", path.join(work, "linked")), ""],
    tag: [(d) => { commit(d); l.git(d, "tag", "keepme"); l.git(d, "reset", "--quiet", "--hard", "HEAD~1"); }, /tag keepme/],
    "remote-ref": [(d) => { l.git(d, "update-ref", "refs/remotes/origin/wip", commit(d)); l.git(d, "reset", "--quiet", "--hard", "HEAD~1"); }, /origin\/wip/],
    "older-stash": [(d) => { edit(d, "2\n"); edit(d, "3\n"); l.git(l.root, "fetch", "--quiet", d, "refs/stash"); }, /stash@\{1\}/],
    detached: [(d) => { l.git(d, "checkout", "--quiet", "--detach"); commit(d); l.git(d, "checkout", "--quiet", "main"); }, /detached HEAD/],
    "linked-outside": [(d) => l.git(d, "worktree", "add", "--quiet", "--detach", path.join(l.home, "elsewhere")), /outside/],
    "linked-gone": [(d) => { const w = path.join(l.home, "gone"); l.git(d, "worktree", "add", "--quiet", "--detach", w); commit(w); rmSync(w, { recursive: true }); }, /linked worktree/],
    submodule: [(d) => { execFileSync("git", ["init", "--quiet", path.join(d, "sub")]); l.git(d, "update-index", "--add", "--cacheinfo", `160000,${commit(path.join(d, "sub"))},sub`); l.git(d, "commit", "--quiet", "-m", "sub"); l.git(l.root, "fetch", "--quiet", d, "HEAD"); }, /submodule/],
    [`x\tclean\t${l.git(l.root, "rev-parse", "HEAD")}\n`]: [(d) => writeFileSync(path.join(d, "new"), "x"), /uncommitted/],
  };
  for (const [name, [prepare]] of Object.entries(cases)) { const d = path.join(work, name); execFileSync("git", ["clone", "--quiet", l.root, d]); prepare(d); }
  writeFileSync(path.join(work, "notes.txt"), "loose");
  for (const dot of [".notes", ".fetched", ".fetch"]) mkdirSync(path.join(work, dot));
  const expected = { ...Object.fromEntries(Object.entries(cases).map(([name, [, keep]]) => [name, keep])), linked: "", "notes.txt": /not a folder/, ".notes": /not a git clone/ };
  const listed = await unclaimedWork({ env: l.env, exec: makeExec(l.env.TEMMO_OPENSHELL_BIN, l.env), sandbox: BOX, owned: new Set(), hostRepo: l.root });
  assert.deepEqual(listed.work.map((w) => w.name).sort(), Object.keys(expected).sort());
  for (const { name, keep } of listed.work) assert.match(keep, expected[name] || /^$/, JSON.stringify(name));
});

test("a listing that is cut off is an error, never an empty sandbox", async () => {
  const exec = async () => ({ code: 0, stdout: "repo\0clean\0", stderr: "" });
  assert.match((await unclaimedWork({ env: {}, exec, sandbox: "s", owned: new Set(), hostRepo: "/" })).error, /cut off/);
});

// A builder that failed: its state, and a clone in its sandbox with a commit the host may lack.
function failedBuilder(t, { labelled = true, phase = "Ready", ...state } = {}) {
  const l = lab(t, { phase: null });
  const id = "stuck-build";
  const name = builderSandbox(id);
  const labels = labelled ? sandboxLabels({ project: "demo", kind: "builder", owner: id }) : {};
  writeFileSync(l.env.FAKE_OPENSHELL_STATE, JSON.stringify({ sandboxes: [{ name, phase, labels }] }));
  const paths = builderPaths(id, l.env);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.state, JSON.stringify({ id, project: "demo", root: l.root, worktree: path.join(l.home, "wt"), phase: "failed", sandboxCreated: true, workspaceUploaded: true, ...state }));
  const box = path.join(l.home, "sandboxes", name);
  mkdirSync(path.join(box, "tools", "git-core"), { recursive: true });
  symlinkSync(findExecutable("git", process.env.PATH), path.join(box, "tools", "git-core", "git"));
  const copy = path.join(box, "work", "wt");
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", l.root, copy], { stdio: "ignore" });
  const commit = () => { l.git(copy, "commit", "--quiet", "--allow-empty", "-m", "built"); };
  return { l, name, paths, copy, commit };
}

for (const labelled of [true, false]) {
  test(`the sweep keeps a failed builder's ${labelled ? "" : "unlabelled "}sandbox until the host has its work`, async (t) => {
    const b = failedBuilder(t, { labelled });
    b.commit();
    assert.deepEqual((await sweepAll(b.l)).destroyed, []);
    assert.ok(b.l.logs.some((line) => line.startsWith(`sandbox ${b.name} kept: wt (HEAD `)), b.l.logs.join("\n"));
    b.l.git(b.l.root, "fetch", "--quiet", b.copy, "HEAD:refs/heads/builder/wt");
    assert.deepEqual((await sweepAll(b.l)).destroyed, [b.name]);
  });
}

test("the sweep keeps a failed builder's sandbox in Error, unless nothing was uploaded or its work was collected", async (t) => {
  const unknown = failedBuilder(t, { phase: "Error" });
  assert.deepEqual((await sweepAll(unknown.l)).destroyed, []);
  const empty = failedBuilder(t, { phase: "Error", workspaceUploaded: false });
  assert.deepEqual((await sweepAll(empty.l)).destroyed, [empty.name]);
  const collected = failedBuilder(t, { collected: true });
  collected.commit();
  assert.deepEqual((await sweepAll(collected.l)).destroyed, [], "a collected copy missing from the host does not count");
  mkdirSync(path.join(collected.paths.back, "wt", ".git"), { recursive: true });
  assert.deepEqual((await sweepAll(collected.l)).destroyed, [collected.name]);
});
