// Merged PR rows from the checkout's own origin/main log (web/server/merged-prs.ts): real git in a scratch repo.
// The deploy timer's fetch is the source, so a snapshot runs git only when origin/main moved; a token in the remote
// URL never reaches a row.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { mergedPrs } from "../web/server/merged-prs.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OLD = "2020-01-02T03:04:05Z"; // A committer date older than any seen time these tests mark.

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

test("merged PR rows come from the origin/main log, newest first", t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "https://github.com/acme/app.git");
  merged(r, "feat: old thing (#100)", OLD);
  merged(r, "feat: newer thing (#102)");
  merged(r, "chore(release): v2.0.0 (#999)");
  merged(r, "docs: a tweak with no number");
  merged(r, "fix: newest thing (#101)");
  const rows = mergedPrs(r.root, Date.now() - 60_000);
  assert.deepEqual(rows.map(row => row.number), ["101", "102"]);
  assert.deepEqual(rows.map(row => row.title), ["fix: newest thing", "feat: newer thing"]);
  assert.equal(rows[0].url, "https://github.com/acme/app/pull/101");
  assert.ok(rows[0].at > Date.now() - 60_000 && rows[0].commit.length === 40);
});

test("the ssh remote form builds the same PR URL", t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "git@github.com:acme/app.git");
  merged(r, "feat: ssh thing (#7)");
  const rows = mergedPrs(r.root, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://github.com/acme/app/pull/7");
});

test("a token in the remote URL never reaches a row", t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "https://ghp_secret123@github.com/acme/app.git");
  merged(r, "feat: token thing (#8)");
  const rows = mergedPrs(r.root, 0);
  assert.equal(rows[0].url, "https://github.com/acme/app/pull/8");
  assert.ok(!JSON.stringify(rows).includes("ghp_secret123"));
});

test("a remote that is not github.com rows without a link", t => {
  const r = repo(t);
  r.git("remote", "add", "origin", "https://gitlab.com/acme/app.git");
  merged(r, "feat: gitlab thing (#9)");
  const rows = mergedPrs(r.root, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, undefined);
});

test("no remote, no origin/main or a git failure rows nothing and raises nothing", t => {
  const r = repo(t);
  merged(r, "feat: no remote yet (#10)");
  const unlink = mergedPrs(r.root, 0);
  assert.equal(unlink.length, 1);
  assert.equal(unlink[0].url, undefined);
  const bare = repo(t); // A checkout with no origin/main at all.
  assert.deepEqual(mergedPrs(bare.root, 0), []);
  assert.deepEqual(mergedPrs(undefined, 0), []);
  assert.deepEqual(mergedPrs(tempDir(t, "merged-prs-missing-"), 0), []); // No such directory.
});