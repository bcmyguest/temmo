// One turn's changes (lib/turn-snapshots.ts, web/server/thread-diff.ts): the worktree when the turn began against the
// worktree when it ended, and a plain reason whenever either side is unknown.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { parseDiff } from "../lib/diff-files.ts";
import { beginTurn, endTurn, overlaps, readTurns, sweepSnapshots, turnsFile } from "../lib/turn-snapshots.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));
const base = "http://127.0.0.1:8798";
const THREAD = "th_" + "1".padStart(16, "0");
const LEAD = "claude#0123456789abcdef";
const OTHER = "codex#fedcba9876543210";

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" }).trim();

async function world(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-turn-diff-");
  const root = path.join(home, "project");
  const tree = path.join(root, ".claude", "worktrees", "wt");
  mkdirSync(root);
  writeFileSync(path.join(root, ".gitignore"), ".claude/\n");
  writeFileSync(path.join(root, "app.css"), "a {\n  color: red;\n}\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  git(root, "worktree", "add", "-q", "-b", "feat/turns", tree);
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), XDG_CONFIG_HOME: xdg }), HOME: home, TEMMO_SCOPE: "off", TEMMO_UI_ORIGIN: "x" };
  const thread = { id: THREAD, project: "demo", title: "Turns", worktree: tree, branch: "feat/turns", status: "active", sessions: [LEAD] };
  const store = { list: async () => [thread], get: async () => thread, sync: async () => ({ assigned: [], created: 0 }) };
  const cfg = loadConfig(env);
  const ui = createUi({ cfg, env, threadClient: () => store });
  t.after(() => ui.close());
  await ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }),
  }), "thread");
  const get = async (query) => {
    const response = await ui.threadDiff(new Request(`${base}/api/thread-diff?${new URLSearchParams({ project: "demo", thread: THREAD, ...query })}`, { headers: { Origin: base } }));
    return { status: response.status, text: await response.text(), caveats: response.headers.get("X-Diff-Caveats") };
  };
  const scope = { stateDir: cfg.stateDir, project: "demo" };
  return {
    root, tree, env, scope, get,
    write: (name, text) => writeFileSync(path.join(tree, name), text),
    begin: (prompt, address = LEAD, cwd = tree) => beginTurn(scope, address, { cwd, prompt, env }),
    end: (address = LEAD, options) => endTurn(scope, address, env, options),
    turns: async () => JSON.parse((await get({ session: LEAD, list: "turns" })).text).turns,
    turn: (id, extra) => get({ session: LEAD, turn: id, ...extra }),
  };
}

// Every file under dir, by path relative to it.
const under = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name))).sort();
const files = text => parseDiff(text).map(file => [file.path, file.kind, file.added, file.removed]);

test("each turn shows only its own edits, committed, uncommitted and untracked", async (t) => {
  const { tree, write, begin, end, turns, turn } = await world(t);
  write("operator.txt", "mine\n");
  await begin("make it blue");
  write("app.css", "a {\n  color: blue;\n}\n");
  git(tree, "commit", "-q", "-am", "blue");
  write("new.css", "b {}\n");
  await end();
  const status = git(tree, "status", "--porcelain");
  await begin("add a margin");
  write("new.css", "b { margin: 0 }\n");
  rmSync(path.join(tree, "operator.txt"));
  await end();

  const [second, first] = await turns();
  assert.deepEqual([first.prompt, first.state, second.prompt], ["make it blue", "ended", "add a margin"]);
  const one = await turn(first.id);
  assert.deepEqual(files(one.text), [["app.css", "update", 1, 1], ["new.css", "add", 1, 0]]);
  assert.equal(one.caveats, null, "the agent's own commit is no caveat");
  assert.deepEqual(files((await turn(second.id)).text), [["new.css", "update", 1, 1], ["operator.txt", "delete", 0, 1]]);
  assert.match(status, /^\?\? new\.css$/m, "the snapshot leaves the checkout's index alone");
  assert.equal(git(tree, "for-each-ref", "--format=%(refname)"), "refs/heads/feat/turns\nrefs/heads/main", "no ref is added");
});

test("an edit of the same size, in the second the file was staged, is not missed", async (t) => {
  const { tree, write, begin, end, turns, turn } = await world(t);
  const second = 1_700_000_000;
  const stamp = name => utimesSync(name, second, second);
  // An edit in the same second would carry the same ctime.
  git(tree, "config", "core.trustctime", "false");
  write("same.txt", "one\n");
  stamp(path.join(tree, "same.txt"));
  git(tree, "add", "same.txt");
  git(tree, "commit", "-q", "-m", "same");
  stamp(path.join(git(tree, "rev-parse", "--absolute-git-dir"), "index"));
  await begin("x");
  write("same.txt", "two\n");
  stamp(path.join(tree, "same.txt"));
  await end();
  assert.deepEqual(files((await turn((await turns())[0].id)).text), [["same.txt", "update", 1, 1]]);
});

test("the open turn follows the worktree; a turn cut off before its end offers no diff", async (t) => {
  const { write, begin, turns, turn } = await world(t);
  await begin("first");
  write("app.css", "a {}\n");
  const [open] = await turns();
  assert.equal(open.state, "open");
  assert.match((await turn(open.id, { rev: "r1" })).text, /\+a \{\}/);
  write("app.css", "a { top: 0 }\n");
  assert.match((await turn(open.id, { rev: "r2" })).text, /\+a \{ top: 0 \}/);
  await begin("second");
  const cut = (await turns()).at(-1);
  assert.equal(cut.state, "unrecorded");
  const refused = await turn(cut.id);
  assert.equal(refused.status, 409);
  assert.match(refused.text, /cut off/);
});

test("commits brought in from the base are flagged, and so is a turn another session shared", async (t) => {
  const { root, tree, write, begin, end, turns, turn } = await world(t);
  await begin("merge main");
  writeFileSync(path.join(root, "theirs.txt"), "upstream\n");
  git(root, "add", "theirs.txt");
  git(root, "commit", "-q", "-m", "theirs");
  git(tree, "merge", "-q", "main");
  await end();
  assert.equal((await turn((await turns())[0].id)).caveats, "moved");
  await begin("alone?");
  await begin("beside it", OTHER);
  write("app.css", "x {}\n");
  await end(OTHER);
  await end();
  assert.equal((await turn((await turns())[0].id)).caveats, "shared");
});

test("a file too large to record is left out and said so, never shown as added or deleted", async (t) => {
  const { write, begin, end, turns, turn } = await world(t);
  write("[log].txt", "small\n");
  await begin("grow the log");
  write("[log].txt", "x".repeat(600 * 1024));
  write("app.css", "y {}\n");
  await end();
  const shown = await turn((await turns())[0].id);
  assert.deepEqual(files(shown.text).map(([name]) => name), ["app.css"]);
  assert.equal(shown.caveats, "skipped");
});

test("an unknown turn or session is refused", async (t) => {
  const { scope, begin, end, turn, get } = await world(t);
  await begin("x");
  await end();
  assert.equal((await turn("1")).status, 404);
  assert.equal((await get({ session: OTHER, list: "turns" })).status, 404);
  assert.throws(() => turnsFile(scope, "../../etc#0123456789abcdef"));
});

test("a snapshot adds no object to the repository, is private, and goes with its turn record", async (t) => {
  const { root, scope, write, begin, end, turns, turn } = await world(t);
  const objects = path.join(root, ".git", "objects");
  const before = under(objects);
  write(".env", "KEY=not-a-real-one\n");
  await begin("read the settings");
  write("app.css", "a {}\n");
  await end();
  await begin("still open");
  write("open.txt", "o\n");
  const [open, ended] = await turns();
  assert.deepEqual(files((await turn(ended.id)).text), [["app.css", "update", 1, 3]]);
  assert.deepEqual(files((await turn(open.id)).text), [["open.txt", "add", 1, 0]]);
  assert.deepEqual(under(objects), before);

  const kept = turnsFile(scope, LEAD).slice(0, -5);
  assert.equal(readdirSync(kept).length, 2);
  assert.ok(under(kept).length > 2);
  assert.equal(statSync(kept).mode & 0o777, 0o700);
  const [first] = readTurns(scope, LEAD);
  for (let n = 0; n < 49; n += 1) await begin(`later ${n}`);
  assert.equal(readTurns(scope, LEAD).length, 50);
  assert.equal(existsSync(path.join(kept, first.store)), false, "the oldest record took its snapshot with it");
  assert.equal(readdirSync(kept).length, 50);
});

test("snapshots older than two weeks are dropped, and their turn says so", async (t) => {
  const { scope, write, begin, end, turns, turn } = await world(t);
  await begin("old");
  write("app.css", "z {}\n");
  await end();
  await begin("new");
  const kept = turnsFile(scope, LEAD).slice(0, -5);
  const [old, fresh] = readTurns(scope, LEAD);
  const past = new Date(Date.now() - 15 * 86_400_000);
  utimesSync(path.join(kept, old.store), past, past);
  await sweepSnapshots(scope.stateDir);
  assert.deepEqual(readdirSync(kept), [fresh.store]);
  const gone = await turn((await turns())[1].id);
  assert.equal(gone.status, 410);
  assert.match(gone.text, /no longer available/);
});

test("a repacked repository keeps a turn's diff; one that lost the turn's commits says it is no longer available", async (t) => {
  const { root, tree, write, begin, end, turns, turn } = await world(t);
  mkdirSync(path.join(tree, "sub"));
  write("sub/a.txt", "one\n");
  write("sub/b.txt", "same\n");
  git(tree, "add", ".");
  git(tree, "commit", "-q", "-m", "sub");
  await begin("x");
  write("sub/a.txt", "two\n");
  await end();
  const [{ id }] = await turns();
  git(root, "gc", "-q", "--prune=now");
  assert.deepEqual(files((await turn(id, { rev: "packed" })).text), [["sub/a.txt", "update", 1, 1]]);
  git(tree, "reset", "-q", "--hard", "main");
  git(root, "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
  rmSync(path.join(root, ".git", "worktrees", "wt", "ORIG_HEAD"), { force: true });
  git(root, "gc", "-q", "--prune=now");
  const lost = await turn(id, { rev: "pruned" });
  assert.equal(lost.status, 410);
  assert.match(lost.text, /no longer available/);
});

test("the agent's own commits on the base branch, amended too, are no caveat; a pull is", async (t) => {
  const { root, write, begin, end, turns, turn, get } = await world(t);
  const commit = (name, ...args) => { writeFileSync(path.join(root, name), `${name}\n`); git(root, "add", name); git(root, "commit", "-q", "-m", name, ...args); };
  const last = async () => (await turn((await turns())[0].id)).caveats;
  await begin("commit on main", LEAD, root);
  commit("one.txt");
  commit("two.txt", "--amend");
  await end();
  assert.equal(await last(), "elsewhere");
  write("theirs.txt", "t\n");
  await begin("fast-forward", LEAD, root);
  git(path.join(root, ".claude/worktrees/wt"), "merge", "-q", "main");
  git(path.join(root, ".claude/worktrees/wt"), "add", "theirs.txt");
  git(path.join(root, ".claude/worktrees/wt"), "commit", "-q", "-m", "theirs");
  git(root, "merge", "-q", "--ff-only", "feat/turns");
  await end();
  assert.equal(await last(), "moved,elsewhere");
  assert.equal((await get({})).status, 200);
});

test("changes inside a submodule or a nested repository are said to be missing", async (t) => {
  const { tree, write, begin, end, turns, turn } = await world(t);
  const nested = path.join(tree, "nested");
  mkdirSync(nested);
  git(nested, "init", "-q");
  writeFileSync(path.join(nested, "in.txt"), "in\n");
  git(nested, "add", ".");
  git(nested, "commit", "-q", "-m", "in");
  await begin("nested");
  writeFileSync(path.join(nested, "in.txt"), "changed\n");
  await end();
  assert.equal((await turn((await turns())[0].id)).caveats, "submodules");
  write(".gitmodules", '[submodule "nested"]\n\tpath = nested\n\turl = ./nested\n');
  git(tree, "add", ".gitmodules", "nested");
  git(tree, "commit", "-q", "-m", "submodule");
  await begin("submodule");
  writeFileSync(path.join(nested, "in.txt"), "again\n");
  await end();
  const shown = await turn((await turns())[0].id);
  assert.deepEqual([shown.text, shown.caveats], ["", "submodules"]);
});

test("a repository with no commits and one with too many untracked files say why in plain words", async (t) => {
  const { root, env, scope } = await world(t);
  const empty = path.join(root, "..", "empty");
  mkdirSync(empty);
  git(empty, "init", "-q");
  await beginTurn(scope, LEAD, { cwd: empty, prompt: "x", env });
  assert.equal(readTurns(scope, LEAD).at(-1).missing, "the repository has no commits yet");
  for (let n = 0; n <= 1000; n += 1) writeFileSync(path.join(root, `u${n}`), "");
  await beginTurn(scope, LEAD, { cwd: root, prompt: "x", env });
  assert.match(readTurns(scope, LEAD).at(-1).missing, /more than 1,000 untracked files/);
  assert.equal(existsSync(turnsFile(scope, LEAD).slice(0, -5)) && readdirSync(turnsFile(scope, LEAD).slice(0, -5)).length > 0, false, "a failed snapshot leaves nothing");
});

test("changed and untracked files over 32 MiB in total leave the turn without a diff, and the reason says so", async (t) => {
  const { tree, scope, write, begin, end } = await world(t);
  for (let n = 0; n < 65; n += 1) write(`big${n}`, Buffer.alloc(512 * 1024));
  await begin("too much");
  assert.match(readTurns(scope, LEAD).at(-1).missing, /untracked files .*more than 32 MiB/);
  assert.deepEqual(readdirSync(turnsFile(scope, LEAD).slice(0, -5)), []);
  for (let n = 0; n < 65; n += 1) rmSync(path.join(tree, `big${n}`));
  truncateSync(path.join(tree, "app.css"), 150 * 1024 * 1024);
  await begin("one large tracked file");
  assert.match(readTurns(scope, LEAD).at(-1).missing, /changed and untracked files .*more than 32 MiB/);
  assert.deepEqual(readdirSync(turnsFile(scope, LEAD).slice(0, -5)), []);
  execFileSync("git", ["-C", tree, "add", "-A"]);
  utimesSync(path.join(tree, "app.css"), 1, 1);
  await begin("large, and only its time changed");
  await end();
  assert.ok(readTurns(scope, LEAD).at(-1).end, "content git already holds is not counted");
});

test("over the total, the oldest finished turns go first and an open one stays", async (t) => {
  const { scope, write, begin, end, turns, turn } = await world(t);
  const load = (n) => write("load.bin", randomBytes(200 * 1024 + n));
  await begin("open since before the others", OTHER);
  for (let n = 0; n < 3; n += 1) { load(n); await begin(`turn ${n}`); await end(); }
  const store = (address, item) => existsSync(path.join(turnsFile(scope, address).slice(0, -5), item.store));
  const alive = () => [...readTurns(scope, OTHER).map(item => store(OTHER, item)), ...readTurns(scope, LEAD).map(item => store(LEAD, item))];
  await sweepSnapshots(scope.stateDir, 1024 * 1024);
  assert.deepEqual(alive(), [true, true, true, true], "under the total nothing goes");
  await sweepSnapshots(scope.stateDir, 550 * 1024);
  assert.deepEqual(alive(), [true, false, true, true]);
  const gone = await turn((await turns()).at(-1).id);
  assert.equal(gone.status, 410);
  assert.match(gone.text, /no longer available/);
  await sweepSnapshots(scope.stateDir, 1);
  assert.deepEqual(alive(), [true, false, false, false], "a turn still open keeps its snapshot");
});

test("the sweep never follows a symlink out of the state directory", async (t) => {
  const { root, scope, begin, end } = await world(t);
  await begin("x");
  await end();
  const outside = path.join(root, "..", "outside");
  const old = new Date(1);
  const kept = ["address", "turns", "project"].map(name => path.join(outside, name, ...{ address: [], turns: [OTHER], project: ["turns", OTHER] }[name], "store"));
  for (const dir of kept) { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, "mine"), "x"); utimesSync(dir, old, old); }
  symlinkSync(path.join(outside, "address"), path.join(scope.stateDir, scope.project, "turns", OTHER));
  mkdirSync(path.join(scope.stateDir, "second"));
  symlinkSync(path.join(outside, "turns"), path.join(scope.stateDir, "second", "turns"));
  symlinkSync(path.join(outside, "project"), path.join(scope.stateDir, "third"));
  await sweepSnapshots(scope.stateDir, 1);
  assert.deepEqual(kept.map(dir => existsSync(path.join(dir, "mine"))), [true, true, true]);
});

test("a turn's end adds to the running total, and counts afresh once that is over the limit", async (t) => {
  const { scope, begin, end } = await world(t);
  const total = path.join(scope.stateDir, "turn-snapshots.json");
  await begin("x");
  assert.equal(existsSync(total), false, "a start checks no total");
  await end();
  const { bytes, at } = JSON.parse(readFileSync(total, "utf8"));
  assert.ok(bytes > 0);
  writeFileSync(total, JSON.stringify({ bytes: 1024, at }));
  await begin("y");
  await end();
  assert.ok(JSON.parse(readFileSync(total, "utf8")).bytes > 1024);
  writeFileSync(total, JSON.stringify({ bytes: 2 ** 40, at }));
  await begin("z");
  await end();
  assert.ok(JSON.parse(readFileSync(total, "utf8")).bytes < 1024 * 1024);
});

test("a full disk leaves the turn unrecorded and no directory behind", async (t) => {
  const { root, tree, env, scope, write, begin } = await world(t);
  const kept = turnsFile(scope, LEAD).slice(0, -5);
  const bin = path.join(root, "..", "bin");
  mkdirSync(bin);
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *" add -u "*) echo part > "$GIT_OBJECT_DIRECTORY/tmp_obj_x"; echo "error: unable to write file: No space left on device" >&2; exit 128;; esac\nexec ${real} "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  const full = { ...env, PATH: `${bin}:${env.PATH}` };
  await beginTurn(scope, LEAD, { cwd: tree, prompt: "x", env: full });
  assert.equal(readTurns(scope, LEAD).at(-1).missing, "the disk is full");
  assert.deepEqual(readdirSync(kept), []);
  await begin("filled during the turn");
  await endTurn(scope, LEAD, full);
  assert.equal(readTurns(scope, LEAD).at(-1).missing, "the disk is full");
  assert.deepEqual(readdirSync(kept), []);
  // The record itself cannot be written, at the end and at the start.
  await begin("no end record");
  chmodSync(path.dirname(kept), 0o500);
  await assert.rejects(endTurn(scope, LEAD, env));
  chmodSync(path.dirname(kept), 0o700);
  assert.deepEqual(readdirSync(kept), []);
  rmSync(turnsFile(scope, LEAD));
  mkdirSync(turnsFile(scope, LEAD));
  write("app.css", "a {}\n");
  await assert.rejects(begin("no record"));
  assert.deepEqual(readdirSync(kept), []);
});

test("a turn's end writes nothing back into a folder deleted while it was read", async (t) => {
  const { root, tree, env, scope, begin } = await world(t);
  const kept = turnsFile(scope, LEAD).slice(0, -5);
  const bin = path.join(root, "..", "bin");
  mkdirSync(bin);
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const deleting = (step, folder) => {
    writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *" ${step} "*) rm -rf "${folder}";; esac\nexec ${real} "$@"\n`);
    chmodSync(path.join(bin, "git"), 0o755);
    return { ...env, PATH: `${bin}:${env.PATH}` };
  };
  await begin("its snapshot is swept");
  await endTurn(scope, LEAD, deleting("add -u", path.join(kept, readTurns(scope, LEAD).at(-1).store)));
  assert.match(readTurns(scope, LEAD).at(-1).missing, /cleaned up/);
  assert.deepEqual(readdirSync(kept), []);
  for (const step of ["rev-parse", "add -u", "write-tree"]) {
    await begin(`deleted at ${step}`);
    await endTurn(scope, LEAD, deleting(step, scope.stateDir));
    assert.equal(existsSync(scope.stateDir), false, step);
  }
  await sweepSnapshots(scope.stateDir);
  assert.equal(existsSync(scope.stateDir), false, "the count");
  assert.ok(existsSync(tree));
});

test("a git child that ignores SIGTERM is ended", async (t) => {
  const { root, tree, env, scope } = await world(t);
  const bin = path.join(root, "..", "bin");
  const pidFile = path.join(bin, "pid");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "git"), `#!${process.execPath}\nprocess.on("SIGTERM", () => {});\nrequire("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  await beginTurn(scope, LEAD, { cwd: tree, prompt: "x", env: { ...env, PATH: bin }, timeoutMs: 1000 });
  assert.match(readTurns(scope, LEAD).at(-1).missing, /too long/);
  const pid = Number(readFileSync(pidFile, "utf8"));
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "the git child to end");
});

test("one turn begun twice is one record", async (t) => {
  const { tree, env, scope, write, begin, end, turns, turn } = await world(t);
  const keyed = () => beginTurn(scope, LEAD, { cwd: tree, prompt: "restarted", env, key: "wf:0" });
  await keyed();
  write("app.css", "a {}\n");
  await keyed();
  await end();
  assert.deepEqual((await turns()).map(row => row.state), ["ended"]);
  assert.deepEqual(files((await turn((await turns())[0].id)).text), [["app.css", "update", 1, 3]], "the first start stands");
  await Promise.all([begin("two hook registrations"), begin("two hook registrations")]);
  await end();
  assert.deepEqual((await turns()).map(row => row.state), ["ended", "ended"]);
  assert.equal(readdirSync(turnsFile(scope, LEAD).slice(0, -5)).length, 2);
});

test("the user's diff settings do not change either diff", async (t) => {
  const { tree, write, begin, end, turns, turn, get } = await world(t);
  for (const [key, value] of [["diff.noprefix", "true"], ["diff.mnemonicPrefix", "true"], ["color.ui", "always"]]) git(tree, "config", key, value);
  await begin("x");
  write("app.css", "a {\n  color: blue;\n}\n");
  mkdirSync(path.join(tree, "b"));
  write("b/new.css", "n\n");
  await end();
  const want = [["app.css", "update", 1, 1], ["b/new.css", "add", 1, 0]];
  assert.deepEqual(files((await turn((await turns())[0].id)).text), want);
  assert.deepEqual(files((await get({})).text), want);
});

test("overlaps: a cut-off turn counts up to its session's next start", () => {
  const turn = { root: "/w", at: 100, end: { at: 200 } };
  const other = (...times) => times.map(([at, end, root = "/w"]) => ({ root, at, ...(end ? { end: { at: end } } : {}) }));
  assert.equal(overlaps(turn, [other([10, 90], [210, 220])]), false);
  assert.equal(overlaps(turn, [other([10, 101])]), true);
  assert.equal(overlaps(turn, [other([10, 0], [90, 95])]), false);
  assert.equal(overlaps(turn, [other([150, 0])]), true);
  assert.equal(overlaps(turn, [other([150, 160, "/elsewhere"])]), false);
});

test("the hooks record a terminal session's turns; one that no prompt began is listed as unrecorded", async (t) => {
  const { tree, env, scope, write } = await world(t);
  const id = "0f0e0d0c-0b0a-0908-0706-050403020100";
  const hook = async (event, extra = {}) => {
    const child = spawn(process.execPath, [HOOK, "--host", "claude"], { env: { ...env, TEMMO_PEER: "claude" }, cwd: tree, stdio: ["pipe", "ignore", "inherit"] });
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: id, cwd: tree, ...extra }));
    assert.deepEqual(await once(child, "close"), [0, null]);
  };
  await hook("Stop");
  await hook("UserPromptSubmit", { prompt: "edit it" });
  write("app.css", "hooked {}\n");
  await hook("Stop");
  const [woken, turn] = readTurns(scope, `claude#${sessionLabel(id)}`);
  assert.match(woken.missing, /no prompt/);
  assert.equal(turn.prompt, "edit it");
  assert.notEqual(turn.start.tree, turn.end.tree);
});

test("the hooks record nothing in a checkout the Diff tab cannot show", async (t) => {
  const { root, env, scope } = await world(t);
  const other = path.join(root, "vendored");
  mkdirSync(other);
  git(other, "init", "-q");
  git(other, "commit", "-q", "--allow-empty", "-m", "other");
  const id = "0f0e0d0c-0b0a-0908-0706-050403020100";
  for (const event of ["UserPromptSubmit", "Stop"]) {
    const child = spawn(process.execPath, [HOOK, "--host", "claude"], { env: { ...env, TEMMO_PEER: "claude" }, cwd: other, stdio: ["pipe", "ignore", "inherit"] });
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: id, cwd: other, prompt: "x" }));
    assert.deepEqual(await once(child, "close"), [0, null]);
  }
  assert.deepEqual(readTurns(scope, `claude#${sessionLabel(id)}`), []);
});

test("the runner records an owned session's turn before the harness gets the prompt, and a sandboxed one as unrecorded", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "openshell"] } });
  const open = adapter.open;
  adapter.open = async (options, context) => {
    const handle = await open(options, context);
    const send = handle.send.bind(handle);
    handle.send = (message) => { writeFileSync(path.join(options.cwd, "agent.txt"), message.text); return send(message); };
    return handle;
  };
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(() => runner.stop());
  await runner.boot();
  const plain = await runner.start({ project: "demo", harness: "claude", prompt: "write a file", place: "folder" });
  const turn = await until(() => readTurns(ctx.cfg, plain.session).find(item => item.end), "the turn's end");
  assert.equal(turn.prompt, "write a file");
  const store = path.join(turnsFile(ctx.cfg, plain.session).slice(0, -5), turn.store);
  assert.equal(execFileSync("git", ["diff", "--name-only", turn.start.tree, turn.end.tree], { cwd: ctx.root, encoding: "utf8", env: { ...process.env, GIT_OBJECT_DIRECTORY: store } }).trim(), "agent.txt");
  const boxed = await runner.start({ project: "demo", harness: "claude", prompt: "boxed", place: "openshell" });
  const hidden = await until(() => readTurns(ctx.cfg, boxed.session)[0], "the sandboxed turn");
  assert.match(hidden.missing, /sandbox/);
});

// A session that ran one turn, whose next snapshots wait on a named pipe for as long as the test holds them.
async function heldSnapshots(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  const bin = tempDir(t, "temmo-gate-");
  const gate = path.join(bin, "gate");
  const reached = path.join(bin, "reached");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *" add -u "*) if [ -p ${gate} ]; then : > ${reached}; read -r _ < ${gate}; fi;; esac\nexec ${real} "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  ctx.env = { ...ctx.env, PATH: `${bin}:${ctx.env.PATH ?? process.env.PATH}` };
  const adapter = createFakeAdapter({ harness: "claude" });
  const refuse = { error: null };
  const open = adapter.open;
  adapter.open = async (...args) => {
    const handle = await open(...args);
    const send = handle.send.bind(handle);
    handle.send = async (input) => { if (refuse.error) throw refuse.error; return send(input); };
    return handle;
  };
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(() => runner.stop());
  await runner.boot();
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "first", place: "folder" });
  const idle = () => until(() => {
    const last = readTurns(ctx.cfg, session).at(-1);
    return last && (last.end || last.missing) && runner.get(session).status === "idle";
  }, "the turn's end");
  await idle();
  return {
    ctx, runner, session, adapter, refuse, idle,
    sent: () => adapter.calls.filter(call => call.op === "send").map(call => call.text),
    async hold(text) {
      rmSync(reached, { force: true });
      execFileSync("mkfifo", [gate]);
      await runner.send(session, { text });
      await until(() => existsSync(reached), "the snapshot to begin");
    },
    release() { writeFileSync(gate, "\n"); rmSync(gate); },
    drop: () => rmSync(gate),
  };
}

test("Stop and Close end a snapshot being taken and cut its turn, which goes unrecorded", async (t) => {
  const { ctx, runner, session, idle, hold, drop } = await heldSnapshots(t);
  await hold("hang");
  assert.equal(runner.get(session).status, "running", "a deploy must see the turn");
  assert.equal((await runner.interrupt(session)).status, "interrupting");
  drop();
  await until(() => readTurns(ctx.cfg, session).at(-1).prompt === "hang", "the cut turn's record");
  await idle();
  const stopped = readTurns(ctx.cfg, session).at(-1);
  assert.equal(stopped.prompt, "hang");
  assert.match(stopped.missing, /stopped before/);
  await hold("hang again");
  assert.equal((await runner.close(session)).status, "ended");
  drop();
});

test("a stopped runner leaves no unrecorded snapshot on disk", async (t) => {
  const { ctx, runner, session, hold, drop } = await heldSnapshots(t);
  const kept = turnsFile(ctx.cfg, session).slice(0, -5);
  await hold("hang");
  assert.equal(readdirSync(kept).length, 2);
  await runner.stop();
  drop();
  assert.deepEqual(readdirSync(kept), readTurns(ctx.cfg, session).filter(turn => !turn.missing).map(turn => turn.store));
  assert.match(readTurns(ctx.cfg, session).at(-1).missing, /stopped before/);
});

test("a steer and a second message during a snapshot arrive once, in order", async (t) => {
  const { runner, session, adapter, idle, hold, release, sent } = await heldSnapshots(t);
  await hold("hang");
  const steer = runner.send(session, { text: "steered", steer: true });
  release();
  assert.equal((await steer).status, "steered");
  await runner.interrupt(session);
  await idle();
  await hold("one");
  await runner.send(session, { text: "two" });
  release();
  await until(() => sent().includes("two"), "the second message");
  await idle();
  assert.deepEqual(sent(), ["first", "hang", "one", "two"]);
  assert.equal(adapter.calls.filter(call => call.op === "steer").length, 1);
});

test("a send that fails, or a runner that stops, leaves nothing waiting on the snapshot and no session running", async (t) => {
  const { ctx, runner, session, refuse, idle, hold, drop } = await heldSnapshots(t);
  await hold("hang");
  refuse.error = new Error("the harness is down");
  const waiting = [runner.interrupt(session), runner.send(session, { text: "late", steer: true })];
  drop();
  assert.deepEqual((await Promise.all(waiting)).map(answer => answer.status), ["idle", "sent"]);
  await idle();
  refuse.error = null;
  await hold("hang");
  const steer = runner.send(session, { text: "during a stop", steer: true }).catch(error => error);
  await runner.stop();
  drop();
  await steer;
  const { runner: next } = makeRunner(ctx, [createFakeAdapter({ harness: "claude" })]);
  t.after(() => next.stop());
  await next.boot();
  await until(() => next.get(session)?.status === "idle", "the restarted session to be idle");
});
