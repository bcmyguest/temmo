// The host commits a sandbox clone lacks are listed with their subjects, and the refusal says how to fix them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { hostOnlyCommits, lacksHostCommits } from "../lib/sandbox-claims.ts";

const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

const repos = [];
after(() => { for (const repo of repos) rmSync(repo, { recursive: true, force: true }); });

function repoWithHostOnlyCommit() {
  const repo = mkdtempSync(join(tmpdir(), "host-only-"));
  repos.push(repo);
  git(repo, "init", "-q", "-b", "feat/x");
  writeFileSync(join(repo, "a.txt"), "a");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "add a");
  const sandboxHead = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "b.txt"), "b");
  git(repo, "add", "b.txt");
  git(repo, "commit", "-q", "-m", "add b");
  return { repo, sandboxHead, hostHead: git(repo, "rev-parse", "HEAD") };
}

test("the host commit the sandbox head lacks is listed with its subject", async () => {
  const { repo, sandboxHead, hostHead } = repoWithHostOnlyCommit();
  assert.deepEqual(await hostOnlyCommits(repo, sandboxHead, process.env), [[hostHead, "add b"]]);
});

test("a sandbox head ahead of the host lacks no host commit", async () => {
  const { repo, hostHead } = repoWithHostOnlyCommit();
  git(repo, "branch", "-f", "sandbox", hostHead);
  writeFileSync(join(repo, "c.txt"), "c");
  git(repo, "add", "c.txt");
  git(repo, "commit", "-q", "-m", "add c");
  const sandboxAhead = git(repo, "rev-parse", "HEAD");
  assert.deepEqual(await hostOnlyCommits(repo, sandboxAhead, process.env), []);
});

test("the refusal names each host-only sha with its subject and the fix", async () => {
  const { repo, sandboxHead, hostHead } = repoWithHostOnlyCommit();
  const message = lacksHostCommits(await hostOnlyCommits(repo, sandboxHead, process.env));
  assert.match(message, new RegExp(`lacks host commit ${hostHead.slice(0, 12)} add b`));
  assert.match(message, /Fix: rebase the sandbox onto origin\/main, or have the operator push the commit$/);
});
