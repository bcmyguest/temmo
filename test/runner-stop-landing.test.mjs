// A runner stop lets the landing that is changing the host worktree finish, starts no other, and leaves the rest to the next start.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../lib/config.ts";
import { LandingDeferred } from "../lib/sandbox-claims.ts";
import { listOwned, writeOwned } from "../lib/sessions/registry.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const helper = (name) => path.join(import.meta.dirname, "helpers", name);
for (const name of ["fake-cursor-agent.mjs", "fake-openshell.mjs"]) chmodSync(helper(name), 0o755);
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();

const records = (t) => Object.fromEntries(listOwned(t.cfg).map((record) => [record.address, record]));
const said = (t, text) => t.fake.state.publishes.filter((p) => p.message.includes(text));

// Idle Cursor sessions on one worktree and sandbox. A runner over t.env has a git that waits in each merge until go().
async function lab(count) {
  const fake = await startFakeNtfy();
  const t = setup(fake);
  after(async () => { await fake.close(); rmSync(t.home, { recursive: true, force: true }); });
  Object.assign(t.env, {
    TEMMO_CURSOR_BIN: helper("fake-cursor-agent.mjs"), TEMMO_OPENSHELL_BIN: helper("fake-openshell.mjs"), FAKE_SANDBOX_CURSOR_BIN: helper("fake-cursor-agent.mjs"),
    FAKE_OPENSHELL_STATE: path.join(t.home, "openshell.json"), FAKE_CURSOR_LOG: path.join(t.home, "cursor.log"), FAKE_CURSOR_UNIQUE: "1",
  });
  t.env.TEMMO_PEERS += ",cursor";
  t.cfg = loadConfig(t.env, { cwd: t.root });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", t.root]);
  git(t.root, "commit", "--quiet", "--allow-empty", "-m", "init");

  const first = makeRunner(t, [cursorAdapter({ env: t.env })]);
  await first.runner.boot();
  const sessions = [];
  for (let i = 0; i < count; i += 1) {
    const { session } = await first.runner.start({ project: "demo", harness: "cursor", place: "openshell", prompt: "offline smoke" });
    await until(() => records(t)[session]?.status === "idle" && !records(t)[session].landing, "idle session");
    sessions.push(session);
  }
  const { cwd } = first.runner.get(sessions[0]);
  await first.runner.stop();
  // Sessions of one thread share a worktree; separate starts do not, so the records are pointed at the first one's.
  for (const record of listOwned(t.cfg)) writeOwned(t.cfg, { ...record, cwd });

  const [merging, open, cut, shim] = ["merging", "open", "cut", "shim"].map((name) => path.join(t.home, name));
  mkdirSync(shim);
  writeFileSync(path.join(shim, "git"), `#!/bin/sh
case " $* " in *" --ff-only "*) echo merge >> "${merging}"; while [ ! -e "${open}" ]; do sleep 0.02; done; [ ! -e "${cut}" ] || exit 143 ;; esac
PATH="\${PATH#*:}" exec git "$@"
`, { mode: 0o755 });
  const sandboxes = path.join(t.home, "sandboxes");
  return {
    ...t, env: { ...t.env, PATH: `${shim}:${t.env.PATH}` }, fake, sessions, cwd,
    clone: path.join(sandboxes, readdirSync(sandboxes)[0], "work", path.basename(cwd)),
    merges: () => (existsSync(merging) ? readFileSync(merging, "utf8").trim().split("\n").length : 0),
    go: () => writeFileSync(open, ""),
    cut: (on) => (on ? writeFileSync(cut, "") : rmSync(cut)),
    sandboxNames: () => JSON.parse(readFileSync(t.env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes.map((s) => s.name),
  };
}

function assertWhole(t) {
  assert.equal(existsSync(path.join(git(t.cwd, "rev-parse", "--absolute-git-dir"), "index.lock")), false, "no index.lock");
  assert.equal(git(t.cwd, "status", "--porcelain"), "", "no half merge");
}

test("a stop finishes the running landing, starts none of the queued closes, and the next start lands them", async () => {
  const t = await lab(3);
  writeFileSync(path.join(t.clone, "early.txt"), "before the stop\n");
  const lines = [];
  const log = (line) => lines.push(line);
  const second = makeRunner(t, [cursorAdapter({ env: t.env })], { log });
  await second.runner.boot();
  const closes = t.sessions.map((session) => second.runner.close(session).catch(() => {}));
  await until(() => t.merges() === 1 && Object.values(records(t)).every((record) => record.closing), "the first landing's merge, with every close recorded");
  const stopped = second.runner.stop();
  t.go();
  await stopped;
  await Promise.all(closes);

  assert.equal(t.merges(), 1, "no landing starts after the stop");
  assertWhole(t);
  assert.equal(readFileSync(path.join(t.cwd, "early.txt"), "utf8"), "before the stop\n", "the running landing finished");
  const left = Object.values(records(t)).filter((record) => record.status !== "ended");
  assert.equal(left.length, 2, "the queued closes stay open");
  assert.equal(t.sandboxNames().length, 1, "their sandbox stays");

  // As when a turn's landing was still queued at the close.
  // A close its own workflow started (a finished builder or wake) has no `closing` on the record.
  left.forEach((record, i) => writeOwned(t.cfg, { ...record, landing: true, ...(i ? { closing: undefined } : {}) }));
  writeFileSync(path.join(t.clone, "late.txt"), "not landed yet\n");
  const third = makeRunner(t, [cursorAdapter({ env: t.env })], { log });
  try {
    await third.runner.boot();
    await until(() => Object.values(records(t)).every((record) => record.status === "ended"), "the next start to end the closes");
    assert.equal(readFileSync(path.join(t.cwd, "late.txt"), "utf8"), "not landed yet\n", "the next start lands their work");
    assertWhole(t);
    assert.deepEqual(t.sandboxNames(), [], "the sandbox goes with the last close");
    assert.deepEqual(said(t, "holds work that is not on the host"), [], "nothing is reported as lost");
    assert.deepEqual(said(t, "not copied to the host worktree yet"), [], "landed work is not reported as uncopied");
    assert.deepEqual(lines.filter((line) => /could not|did not land|kept/.test(line)), [], "nothing is logged as unlanded");
  } finally {
    await third.runner.stop();
  }
});

test("a landing whose git dies with the stop, as under KillMode=control-group, is left to the next start", async () => {
  const t = await lab(1);
  writeFileSync(path.join(t.clone, "work.txt"), "work\n");
  const second = makeRunner(t, [cursorAdapter({ env: t.env })]);
  await second.runner.boot();
  const closed = second.runner.close(t.sessions[0]).catch(() => {});
  await until(() => t.merges() === 1, "the merge");
  t.cut(true);
  const stopped = second.runner.stop();
  t.go();
  await stopped;
  await closed;
  t.cut(false);
  assert.notEqual(records(t)[t.sessions[0]].status, "ended", "the close is not over");
  assert.equal(t.sandboxNames().length, 1, "the sandbox stays");
  const third = makeRunner(t, [cursorAdapter({ env: t.env })]);
  try {
    await third.runner.boot();
    await until(() => records(t)[t.sessions[0]].status === "ended", "the next start to end the close");
    assert.equal(readFileSync(path.join(t.cwd, "work.txt"), "utf8"), "work\n");
    assert.deepEqual(t.sandboxNames(), []);
    assertWhole(t);
  } finally {
    await third.runner.stop();
  }
});

test("a turn whose landing a stop left behind lands at the next start, with no message to the session", async () => {
  const t = await lab(2);
  const [closing, working] = t.sessions;
  writeFileSync(path.join(t.clone, "loose.txt"), "loose\n");
  const second = makeRunner(t, [cursorAdapter({ env: t.env })]);
  await second.runner.boot();
  const closed = second.runner.close(closing).catch(() => {});
  await until(() => t.merges() === 1, "the close's merge");
  await second.runner.send(working, { text: "go on" });
  await until(() => records(t)[working].landing, "the turn's landing");
  const stopped = second.runner.stop();
  t.go();
  await stopped;
  await closed;
  assert.equal(records(t)[working].landing, true, "the record says a landing is due");
  assert.deepEqual(said(t, "not copied to the host worktree yet"), [], "the stop reports no failure");

  // The turn's commit, on top of what the close landed.
  git(t.clone, "fetch", "--quiet", t.cwd, "HEAD");
  git(t.clone, "reset", "--quiet", "--hard", "FETCH_HEAD");
  writeFileSync(path.join(t.clone, "turn.txt"), "turn\n");
  git(t.clone, "add", "turn.txt");
  git(t.clone, "commit", "--quiet", "-m", "from the turn");
  const third = makeRunner(t, [cursorAdapter({ env: t.env })]);
  try {
    await third.runner.boot();
    await until(() => !records(t)[working].landing, "the landing");
    assert.equal(git(t.cwd, "log", "-1", "--format=%s"), "from the turn");
    assert.equal(third.runner.get(working).status, "idle");
    assertWhole(t);
  } finally {
    await third.runner.stop();
  }
});

test("a CLI sandbox that is stopping keeps the session's claim, copy and sandbox for the next start", async () => {
  const t = await lab(1);
  const claude = path.join(t.home, "claude");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const env = { ...t.env, TEMMO_CLAUDE_BIN: claude };
  const sandbox = createClaudeSandbox({ env });
  const box = await sandbox.open({ project: "demo", cwd: t.cwd, home: t.home, log() {} });
  writeFileSync(path.join(t.home, "sandboxes", box.name, "work", path.basename(t.cwd), "kept.txt"), "kept\n");
  sandbox.suspend();
  await assert.rejects(box.syncBack(() => {}, { commitsOnly: true }), LandingDeferred);
  await assert.rejects(box.close(() => {}), LandingDeferred);
  assert.ok(t.sandboxNames().includes(box.name), "the sandbox stays");
  assert.equal(existsSync(path.join(t.cwd, "kept.txt")), false, "nothing lands");

  const next = createClaudeSandbox({ env });
  const record = { address: "claude#aaaaaaaaaaaaaaaa", project: "demo", place: "openshell", status: "idle", cwd: t.cwd };
  next.restore(record);
  t.go();
  assert.equal(await next.release(record), true);
  assert.equal(readFileSync(path.join(t.cwd, "kept.txt"), "utf8"), "kept\n");
  assert.equal(t.sandboxNames().includes(box.name), false, "the release deletes it");
});

test("a stopping Cursor adapter waits for the client of a session it just closed", async () => {
  const t = await lab(1);
  const exitWhen = path.join(t.home, "exit");
  const env = { ...t.env, FAKE_CURSOR_EXIT_WHEN: exitWhen, TEMMO_ALLOW_HOST_AGENT: "1" };
  const adapter = cursorAdapter({ env });
  const handle = await adapter.open({ project: "demo", cwd: t.cwd, permissionMode: "full-access", permission: { force: true }, env },
    { emit() {}, log() {}, signal: new AbortController().signal });
  adapter.suspend();
  await handle.close();
  const down = adapter.shutdown();
  writeFileSync(exitWhen, "");
  await down;
  assert.match(readFileSync(env.FAKE_CURSOR_LOG, "utf8"), /"kind":"exit"/);
});
