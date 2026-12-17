// A restack records the verify on the PR it moved, at the rebased head (lib/pr-head.ts). Drives mergeSweep through a
// two-PR stack against real git repos: a record that fails leaves the PR open and says so in the task; one that passes
// names the rebased head in the PR body.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkRecord } from "../harness-core/verify.mjs";
import { execRun } from "../lib/land.ts";
import { mergeSweep } from "../lib/merge-sweep.ts";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8").replace('"mode": "shadow"', '"mode": "live"');
const HARNESS = new URL("../harness-core/bin/harness.mjs", import.meta.url).pathname;
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...argv) => execFileSync("git", argv, { cwd, env: ENV, encoding: "utf8" }).trim();
const put = (dir, file, text) => { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); };
const commit = (dir, files, message) => { for (const [file, text] of Object.entries(files)) put(dir, file, text); git(dir, "add", "-A"); git(dir, "commit", "-qm", message); return git(dir, "rev-parse", "HEAD"); };
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

// origin with main, team/runbase (#1) and team/runtop1 (#2) stacked on it; the sweep merges #1 and restacks #2.
// A PR body starts as TOP_BODY; gh view/edit read and write it. viewFails makes gh pr view refuse.
const TOP_BODY = "Ships the top change.\n";
async function stack(t, { viewFails = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sweep-restack-record-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(root, "seed");
  git(root, "clone", "-q", origin, seed);
  commit(seed, { ".temmo/factory/merge-policy.json": POLICY, "lib/a.ts": "a\n", "lib/c.ts": "1\n2\n3\n" }, "init");
  git(seed, "push", "-q", "origin", "HEAD:main");
  git(seed, "checkout", "-qb", "team/runbase");
  const base = commit(seed, { "lib/b.ts": "b\n" }, "feat: base");
  const head = commit(seed, { "lib/c.ts": "1\n2\n3\ntop\n" }, "feat: top");
  git(seed, "push", "-q", "origin", `${base}:refs/heads/team/runbase`, `${head}:refs/heads/team/runtop1`);
  const host = join(root, "host");
  git(root, "clone", "-q", origin, host);
  const hub = join(root, "hub");
  git(root, "clone", "-q", origin, hub);
  const open = new Map([[1, "team/runbase"], [2, "team/runtop1"]]);
  const bodies = new Map([[2, TOP_BODY]]);
  const run = async (file, argv, options = {}) => {
    // The harness CLI runs for real: the record is written by harness verify, not faked.
    if (file === process.execPath && argv[0] === HARNESS) return execRun(file, argv, options);
    // The harness gate (node harness-core/bin/harness.mjs gate ...) answers "merge": this temp checkout has no harness-core.
    if (file === process.execPath) return ok(JSON.stringify({ action: "merge", level: "low", reason: "ok" }));
    if (file !== "gh") return execRun(file, argv, { ...options, env: ENV });
    if (argv[1] === "list") {
      const prs = [...open].map(([number, branch]) => ({ number, headRefName: branch, headRefOid: git(origin, "rev-parse", branch), isDraft: true, statusCheckRollup: green }));
      return ok(JSON.stringify(prs));
    }
    if (argv[0] === "api") return ok(JSON.stringify({ filename: "lib/b.ts", status: "added", additions: 1, deletions: 0 }));
    if (argv[1] === "view") {
      if (viewFails) return { status: 1, stdout: "", stderr: "gh: could not reach GitHub" };
      return ok(JSON.stringify({ body: bodies.get(Number(argv[2])) ?? "" }));
    }
    if (argv[1] === "edit") {
      const i = argv.indexOf("--body-file");
      bodies.set(Number(argv[2]), readFileSync(argv[i + 1], "utf8"));
      return ok();
    }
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
    return ok();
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
  const runOf = (id) => ({ id, instances: { reviewer: [id === "runbase" ? "run:a#reviewer" : "run:b#reviewer"] } });
  const sweep = async () => (await mergeSweep({ cwd: host, tasks, runOf, run })).map((item) => [item.pr, item.action, item.detail]);
  return { origin, tasks: list, bodies, open, sweep };
}

test("a restack whose verify record fails: the tick finishes, the PR stays open, and the task says verify not recorded", async (t) => {
  const s = await stack(t, { viewFails: true });
  const result = await s.sweep();
  assert.deepEqual(result.map(([pr, action]) => [pr, action]), [[1, "merged"], [2, "restacked"]]);
  assert.equal(s.open.has(2), true, "the restacked PR stays open");
  assert.equal(s.bodies.get(2), TOP_BODY, "no record was written, and the body is untouched");
  const top = s.tasks.find((task) => task.id === "top");
  assert.notEqual(top.status, "blocked", "a failed record does not block the task");
  const text = top.progress.at(-1).text;
  assert.match(text, /^restacked /);
  assert.match(text, /verify not recorded: /);
  assert.match(text, /could not reach GitHub/);
});

test("a restack whose verify passes records it on the PR at the rebased head", async (t) => {
  const s = await stack(t);
  const previous = process.env.HARNESS_VERIFY_CMD;
  process.env.HARNESS_VERIFY_CMD = "echo checks-pass";
  t.after(() => { if (previous === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = previous; });
  assert.deepEqual((await s.sweep()).map(([pr, action]) => [pr, action]), [[1, "merged"], [2, "restacked"]]);
  const rebased = git(s.origin, "rev-parse", "team/runtop1");
  const body = s.bodies.get(2);
  assert.ok(body.startsWith("Ships the top change."), body);
  assert.equal(checkRecord(body, rebased).ok, true, "the record names the rebased head");
  const top = s.tasks.find((task) => task.id === "top");
  assert.doesNotMatch(top.progress.at(-1).text, /verify not recorded/);
});
