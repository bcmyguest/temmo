// Merged PR rows from the checkout's own origin/main log (web/server/merged-prs.ts): real git in a scratch repo.
// The deploy timer's fetch is the source, so a snapshot runs git only when origin/main moved; a token in the remote
// URL never reaches a row.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createMergedPrs } from "../web/server/merged-prs.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const OLD = "2020-01-02T03:04:05Z"; // A committer date older than any seen time these tests mark.
const WINDOW_MS = 5000;
// A scratch HOME for the whole file, so no test reads the operator's ~/.config/temmo.
const home = tempDir(fileEnd, "merged-prs-home-");
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = path.join(home, ".config");

function repo(t) {
  const root = tempDir(t, "merged-prs-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "-b", "main");
  const commit = (title, committerDate) => {
    execFileSync("git",
      ["-c", "user.name=Builder", "-c", "user.email=builder@example.test", "commit", "-q", "--allow-empty", "-m", title],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...(committerDate ? { GIT_COMMITTER_DATE: committerDate } : {}) } });
    return git("rev-parse", "HEAD");
  };
  const setMain = sha => git("update-ref", "refs/remotes/origin/main", sha);
  return { root, git, commit, setMain };
}

// One commit on main naming a PR, then origin/main moved to it; returns the commit sha.
function merged(repo, title, committerDate) {
  const sha = repo.commit(title, committerDate);
  repo.setMain(sha);
  return sha;
}

// A `git` on PATH that appends each call's arguments to a file, then runs the real git. Install it after the scratch
// repo is built so the setup calls stay out of the log.
function countingGit(t) {
  const bin = tempDir(t, "merged-prs-bin-");
  const log = path.join(bin, "calls.txt");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$GIT_CALLS"\nexec "$REAL_GIT" "$@"\n`, { mode: 0o755 });
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_CALLS: log, REAL_GIT: real };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  return { calls, revParses: () => calls().filter(line => line.startsWith("rev-parse")).length };
}

test("merged PR rows come from the origin/main log, newest first", async t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "https://github.com/acme/app.git");
  merged(r, "feat: old thing (#100)", OLD);
  merged(r, "feat: newer thing (#102)");
  merged(r, "chore(release): v2.0.0 (#999)");
  merged(r, "docs: a tweak with no number");
  merged(r, "fix: newest thing (#101)");
  const m = createMergedPrs({ broadcast: () => {} });
  await m.refresh(r.root);
  const rows = m.rows(r.root, Date.now() - 60_000);
  assert.deepEqual(rows.map(row => row.number), ["101", "102"]);
  assert.deepEqual(rows.map(row => row.title), ["fix: newest thing", "feat: newer thing"]);
  assert.equal(rows[0].url, "https://github.com/acme/app/pull/101");
  assert.ok(rows[0].at > Date.now() - 60_000 && rows[0].commit.length === 40);
});

test("the ssh remote form builds the same PR URL", async t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "git@github.com:acme/app.git");
  merged(r, "feat: ssh thing (#7)");
  const m = createMergedPrs({ broadcast: () => {} });
  await m.refresh(r.root);
  const rows = m.rows(r.root, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://github.com/acme/app/pull/7");
});

test("a token in the remote URL never reaches a row", async t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "https://ghp_secret123@github.com/acme/app.git");
  merged(r, "feat: token thing (#8)");
  const m = createMergedPrs({ broadcast: () => {} });
  await m.refresh(r.root);
  const rows = m.rows(r.root, 0);
  assert.equal(rows[0].url, "https://github.com/acme/app/pull/8");
  assert.ok(!JSON.stringify(rows).includes("ghp_secret123"));
});

test("a remote that is not github.com rows without a link", async t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "https://gitlab.com/acme/app.git");
  merged(r, "feat: gitlab thing (#9)");
  const m = createMergedPrs({ broadcast: () => {} });
  await m.refresh(r.root);
  const rows = m.rows(r.root, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, undefined);
});

test("no remote, no origin/main or a git failure rows nothing and raises nothing", async t => {
  const r = repo(t);
  merged(r, "feat: no remote yet (#10)");
  const m = createMergedPrs({ broadcast: () => {} });
  await m.refresh(r.root);
  const unlink = m.rows(r.root, 0);
  assert.equal(unlink.length, 1);
  assert.equal(unlink[0].url, undefined);
  const bare = repo(t); // A checkout with no origin/main at all.
  await m.refresh(bare.root);
  assert.deepEqual(m.rows(bare.root, 0), []);
  assert.deepEqual(m.rows(undefined, 0), []);
  const missing = tempDir(t, "merged-prs-missing-"); // No such directory.
  await m.refresh(missing);
  assert.deepEqual(m.rows(missing, 0), []);
});

test("rows is empty before any refresh and spawns nothing until refresh runs", async t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "https://github.com/acme/app.git");
  merged(r, "feat: first sight (#300)");
  const git = countingGit(t);
  const m = createMergedPrs({ broadcast: () => {} });
  assert.deepEqual(m.rows(r.root, 0), []);
  assert.deepEqual(git.calls(), [], "rows spawns no git in the same call");
  await new Promise(resolve => setImmediate(resolve));
  await m.refresh(r.root);
  assert.deepEqual(m.rows(r.root, 0).map(row => row.number), ["300"]);
  assert.ok(git.revParses() >= 1);
});

test("a failed git log keeps the last good rows and retries after the window", async t => {
  const r = repo(t);
  let clock = Date.parse("2030-01-01T00:00:00Z");
  t.mock.method(Date, "now", () => clock);
  merged(r, "feat: first thing (#200)");
  const m = createMergedPrs({ broadcast: () => {} });
  await m.refresh(r.root);
  assert.deepEqual(m.rows(r.root, 0).map(row => row.number), ["200"]);
  // A second commit lands on origin/main, so the next refresh reads the log.
  const second = r.commit("feat: second thing (#201)");
  r.setMain(second);
  // A loose ref pointing at an object git does not have: rev-parse still resolves the ref, but git log fails on the
  // bad object, which is the failure the cache must not swallow.
  const ref = path.join(r.root, ".git", "refs", "remotes", "origin", "main");
  writeFileSync(ref, "f".repeat(40) + "\n");
  clock += WINDOW_MS;
  await m.refresh(r.root);
  assert.deepEqual(m.rows(r.root, 0).map(row => row.number), ["200"], "the failed read keeps the last good rows");
  // Restore the ref; inside the window the failed read is not retried, and after it the read succeeds.
  r.setMain(second);
  clock += WINDOW_MS - 1;
  await m.refresh(r.root);
  assert.deepEqual(m.rows(r.root, 0).map(row => row.number), ["200"], "the window holds the failed read");
  clock += 1;
  await m.refresh(r.root);
  assert.deepEqual(m.rows(r.root, 0).map(row => row.number), ["201", "200"], "the rows return once the window passes");
});

test("a changed main broadcasts exactly once, and an unchanged one does not", async t => {
  const r = repo(t);
  let clock = Date.parse("2030-01-01T00:00:00Z");
  t.mock.method(Date, "now", () => clock);
  let broadcasts = 0;
  const m = createMergedPrs({ broadcast: () => { broadcasts++; } });
  merged(r, "feat: one (#1)");
  await m.refresh(r.root);
  assert.equal(broadcasts, 1, "the first rows broadcast once");
  clock += WINDOW_MS;
  await m.refresh(r.root);
  assert.equal(broadcasts, 1, "an unchanged main does not broadcast");
  // A commit without a PR number moves origin/main but changes no rows.
  r.setMain(r.commit("docs: no number"));
  clock += WINDOW_MS;
  await m.refresh(r.root);
  assert.equal(broadcasts, 1, "a sha change with the same rows does not broadcast");
  merged(r, "feat: two (#2)");
  clock += WINDOW_MS;
  await m.refresh(r.root);
  assert.equal(broadcasts, 2, "changed rows broadcast once");
});

test("two concurrent refreshes of one checkout run git once", async t => {
  const r = repo(t);
  merged(r, "feat: concurrent (#400)");
  const git = countingGit(t);
  const m = createMergedPrs({ broadcast: () => {} });
  const first = m.refresh(r.root);
  const second = m.refresh(r.root);
  assert.equal(first, second, "the second call returns the running promise");
  await first;
  assert.equal(git.revParses(), 1);
  assert.deepEqual(m.rows(r.root, 0).map(row => row.number), ["400"]);
});

test("a checkout is checked at most once per 5 s window", async t => {
  const r = repo(t);
  merged(r, "feat: windowed (#500)");
  let clock = Date.parse("2030-01-01T00:00:00Z");
  t.mock.method(Date, "now", () => clock);
  const git = countingGit(t);
  const m = createMergedPrs({ broadcast: () => {} });
  await m.refresh(r.root);
  assert.equal(git.revParses(), 1);
  clock += WINDOW_MS - 1;
  await m.refresh(r.root);
  assert.equal(git.revParses(), 1, "inside the window git does not run");
  clock += 1;
  await m.refresh(r.root);
  assert.equal(git.revParses(), 2, "at the window's end git runs again");
});
