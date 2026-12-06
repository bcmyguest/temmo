import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { requestLand } from "../lib/land.ts";

const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

const git = (cwd, ...argv) => execFileSync("git", ["-c", "user.email=t@x", "-c", "user.name=t", "-c", "advice.pushUpdateRejected=false", ...argv], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// A bare origin with team/demo at "one"; a second clone then commits "two" and pushes it, so the first clone's
// push of "four" on team/demo is rejected as non-fast-forward.
function diverged() {
  const root = mkdtempSync(join(tmpdir(), "push-rejected-"));
  dirs.push(root);
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", remote);
  const a = join(root, "a");
  git(root, "init", "-q", a);
  git(a, "commit", "-q", "--allow-empty", "-m", "base");
  git(a, "branch", "-M", "main");
  git(a, "push", "-q", remote, "main");
  git(a, "checkout", "-q", "-b", "team/demo");
  git(a, "commit", "-q", "--allow-empty", "-m", "one");
  git(a, "push", "-q", remote, "team/demo");
  const b = join(root, "b");
  git(root, "clone", "-q", remote, b);
  git(b, "checkout", "-q", "team/demo");
  git(b, "commit", "-q", "--allow-empty", "-m", "four");
  git(a, "commit", "-q", "--allow-empty", "-m", "two");
  git(a, "push", "-q", remote, "team/demo");
  return { remote, b };
}

test("a push rejected as non-fast-forward names the cause and the rejected ref", async () => {
  const { b } = diverged();
  const err = await requestLand("team/demo", { cwd: b }).then(() => null, (e) => e);
  assert.ok(err, "the push should be refused");
  assert.match(err.message, /^git push team\/demo failed: /);
  assert.match(err.message, /non-fast-forward/);
  assert.match(err.message, /! \[rejected\]\s+team\/demo -> team\/demo \(fetch first\)/);
});

test("a push to a missing origin names that origin is unreachable", async () => {
  const root = mkdtempSync(join(tmpdir(), "push-missing-"));
  dirs.push(root);
  const repo = join(root, "r");
  git(root, "init", "-q", repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "x");
  git(repo, "checkout", "-q", "-b", "team/demo");
  git(repo, "remote", "add", "origin", join(root, "nowhere.git"));
  const err = await requestLand("team/demo", { cwd: repo }).then(() => null, (e) => e);
  assert.ok(err, "the push should be refused");
  assert.match(err.message, /origin is unreachable or refuses this host's credentials: an operator fix is needed/);
});
