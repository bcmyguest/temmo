// The merge sweep reports a restacked head whose recorded verify failed (the copy of the restack setup, with the verify field).
// The merge sweep restacks team/* PRs stacked on a merged one, against real git repos and a gh that rebase-merges like GitHub.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execRun } from "../lib/land.ts";
import { mergeSweep } from "../lib/merge-sweep.ts";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8").replace('"mode": "shadow"', '"mode": "live"');
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...argv) => execFileSync("git", argv, { cwd, env: ENV, encoding: "utf8" }).trim();
const put = (dir, file, text) => { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); };
const commit = (dir, files, message) => { for (const [file, text] of Object.entries(files)) put(dir, file, text); git(dir, "add", "-A"); git(dir, "commit", "-qm", message); return git(dir, "rev-parse", "HEAD"); };
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];

// origin with main, team/runbase (#1) and team/runtop1 (#2) stacked on it; mainChange lands on main before the sweep.
function stack(t, { top, mainChange }) {
  const root = mkdtempSync(join(tmpdir(), "sweep-restack-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(root, "seed");
  git(root, "clone", "-q", origin, seed);
  commit(seed, { ".temmo/factory/merge-policy.json": POLICY, "lib/a.ts": "a\n", "lib/c.ts": "1\n2\n3\n" }, "init");
  git(seed, "push", "-q", "origin", "HEAD:main");
  git(seed, "checkout", "-qb", "team/runbase");
  const base = commit(seed, { "lib/b.ts": "b\n" }, "feat: base");
  const head = commit(seed, top, "feat: top");
  git(seed, "push", "-q", "origin", `${base}:refs/heads/team/runbase`, `${head}:refs/heads/team/runtop1`);
  if (mainChange) { git(seed, "checkout", "-q", "main"); git(seed, "reset", "-q", "--hard", "origin/main"); commit(seed, mainChange, "fix: on main"); git(seed, "push", "-q", "origin", "HEAD:main"); }
  const host = join(root, "host");
  git(root, "clone", "-q", origin, host);
  const hub = join(root, "hub");
  git(root, "clone", "-q", origin, hub);
  const open = new Map([[1, "team/runbase"], [2, "team/runtop1"]]);
  const run = async (file, argv, options = {}) => {
    // The harness gate (node harness-core/bin/harness.mjs gate ...) answers "merge": this temp checkout has no harness-core.
    if (file === process.execPath) return { status: 0, stdout: JSON.stringify({ action: "merge", level: "low", reason: "ok" }), stderr: "" };
    if (file !== "gh") return execRun(file, argv, { ...options, env: ENV });
    if (argv[1] === "list") {
      const prs = [...open].map(([number, branch]) => ({ number, headRefName: branch, headRefOid: git(origin, "rev-parse", branch), isDraft: true, statusCheckRollup: green }));
      return { status: 0, stdout: JSON.stringify(prs), stderr: "" };
    }
    if (argv[0] === "api") return { status: 0, stdout: JSON.stringify({ filename: "lib/b.ts", status: "added", additions: 1, deletions: 0 }), stderr: "" };
    if (argv[1] === "merge") {
      const number = Number(argv[2]);
      const branch = open.get(number);
      if (git(origin, "rev-parse", branch) !== argv.at(-1)) return { status: 1, stdout: "", stderr: "head moved" };
      // GitHub's rebase merge replays the PR's commits onto main with a new committer date, so every SHA changes.
      git(hub, "fetch", "-q", "origin");
      git(hub, "checkout", "-q", "--detach", "origin/main");
      for (const sha of git(hub, "rev-list", "--reverse", `origin/main..origin/${branch}`).split("\n").filter(Boolean)) {
        execFileSync("git", ["cherry-pick", "--allow-empty", sha], { cwd: hub, env: { ...ENV, GIT_COMMITTER_DATE: "2030-01-01T00:00:00Z" }, stdio: "ignore" });
      }
      git(hub, "push", "-q", "origin", "HEAD:main");
      open.delete(number);
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const list = [
    { id: "base", progress: [{ by: "run:a#reviewer", text: `approved ${base}` }] },
    { id: "top", progress: [{ by: "run:b#reviewer", text: `approved ${head}` }] },
  ];
  const tasks = {
    list: () => list,
    update: async (id, patch) => {
      const task = list.find((item) => item.id === id);
      if (patch.status) task.status = patch.status;
      if (patch.progress) task.progress.push(patch.progress);
      return task;
    },
  };
  // Each branch is its own run; its reviewer is the one that approved it.
  const runOf = (id) => ({ id, instances: { reviewer: [id === "runbase" ? "run:a#reviewer" : "run:b#reviewer"] } });
  const sweep = async () => (await mergeSweep({ cwd: host, tasks, runOf, run })).map((item) => [item.pr, item.action, item.detail, item.verify]);
  return { origin, head, tasks: list, sweep };
}

test("a restacked head whose recorded verify fails says so on the action and the task progress", async (t) => {
  const s = stack(t, { top: { "lib/c.ts": "1\n2\n3\ntop\n" } });
  const [, [pr, action, detail, verify]] = await s.sweep();
  assert.equal(pr, 2);
  assert.equal(action, "restacked");
  assert.equal(detail, "patch-id unchanged", "the detail stays the patch-id result");
  assert.match(verify, /verify record failed/, "the sweep action carries the failed record");
  const top = s.tasks.find((task) => task.id === "top");
  assert.match(top.progress.at(-1).text, /restacked .* after #1 merged: patch-id unchanged; recorded verify failed: verify record failed/);
  assert.equal(top.status, undefined, "a failed record does not block the task");
});
