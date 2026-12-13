// request_pr with branch: a factory lane's branch in the shared team-<run> clone lands as its own team/<run>--<slug> PR,
// never force-pushed, and the sandbox clone's branch reaches the host repo as that ref.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execRun } from "../lib/land.ts";
import { landSandboxBranch, makeExec } from "../lib/sandbox-claims.ts";
import { branchSlug, laneBranch, pushSessionPr, requestSessionPr } from "../lib/sandbox-pr.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { idle, lab } from "./helpers/sandbox-lab.mjs";

const OPENSHELL = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
chmodSync(OPENSHELL, 0o755);
const RUN = "abc123";
const sh = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function commit(cwd, file) {
  writeFileSync(join(cwd, file), `${file}\n`);
  sh(cwd, "add", file);
  sh(cwd, "commit", "--quiet", "-m", `add ${file}`);
  return sh(cwd, "rev-parse", "HEAD");
}

// A bare origin with main and the run's own team/<run> branch, and a work tree on team/<run> with lane branches.
function repo(t) {
  const root = tempDir(t, "temmo-lane-branch-");
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", work]);
  sh(work, "remote", "add", "origin", origin);
  commit(work, "base.txt");
  sh(work, "push", "--quiet", "origin", "main");
  sh(work, "fetch", "--quiet", "origin");
  sh(work, "checkout", "--quiet", "-b", `team/${RUN}`);
  commit(work, "team.txt");
  sh(work, "push", "--quiet", "origin", `team/${RUN}`);
  for (const lane of ["lane/a", "lane/b"]) {
    sh(work, "branch", lane, "main");
  }
  return { root, origin, work };
}

function onBranch(work, branch, file) {
  sh(work, "checkout", "--quiet", branch);
  const head = commit(work, file);
  sh(work, "checkout", "--quiet", `team/${RUN}`);
  return head;
}

// git runs for real (pushes reach the bare origin); gh is faked with one PR per head branch.
function host() {
  const calls = [];
  const prs = new Map();
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh" && argv[1] === "list") {
      const head = argv[argv.indexOf("--head") + 1];
      return ok(JSON.stringify(prs.has(head) ? [{ url: prs.get(head), state: "OPEN" }] : []));
    }
    if (file === "gh" && argv[1] === "create") {
      const head = argv[argv.indexOf("--head") + 1];
      const url = `https://github.com/acme/demo/pull/${300 + prs.size}`;
      prs.set(head, url);
      return ok(`${url}\n`);
    }
    if (file === "gh") return ok();
    return execRun(file, argv, options);
  };
  return { run, calls, prs };
}

test("the lane slug lowercases and folds other characters into single dashes", () => {
  assert.equal(branchSlug("lane/Feature_X..y"), "lane-feature_x-y");
  assert.equal(laneBranch(RUN, "lane/a"), `team/${RUN}--lane-a`);
});

test("request_pr with branch pushes each lane as team/<run>--<slug> and opens a distinct PR per lane", async (t) => {
  const { origin, work } = repo(t);
  const a = onBranch(work, "lane/a", "a.txt");
  const b = onBranch(work, "lane/b", "b.txt");
  const h = host();
  const first = await pushSessionPr({ cwd: work, note: "npm test: 3 pass", branch: "lane/a", run: h.run });
  const second = await pushSessionPr({ cwd: work, note: "npm test: 3 pass", branch: "lane/b", run: h.run });
  assert.deepEqual([first.branch, first.created], [`team/${RUN}--lane-a`, true]);
  assert.deepEqual([second.branch, second.created], [`team/${RUN}--lane-b`, true]);
  assert.notEqual(first.url, second.url);
  assert.equal(sh(origin, "rev-parse", `refs/heads/team/${RUN}--lane-a`), a);
  assert.equal(sh(origin, "rev-parse", `refs/heads/team/${RUN}--lane-b`), b);
  // The session's own branch stays where it was; the worktree never left it.
  assert.equal(sh(work, "rev-parse", "--abbrev-ref", "HEAD"), `team/${RUN}`);
  assert.equal(h.calls.some((c) => c[0] === "git" && c[1] === "push" && c.some((arg) => arg.startsWith("+") || arg === "--force")), false);
  // A second request for the same lane updates its PR rather than opening another.
  const again = await pushSessionPr({ cwd: work, note: "npm test: 4 pass", branch: "lane/a", run: h.run });
  assert.deepEqual([again.url, again.created], [first.url, false]);
});

test("a rebased lane is never force-pushed: its head goes to team/<run>--<slug>-r1 and supersedes the old PR", async (t) => {
  const { origin, work } = repo(t);
  const old = onBranch(work, "lane/a", "a.txt");
  const h = host();
  const first = await pushSessionPr({ cwd: work, note: "proof", branch: "lane/a", run: h.run });
  sh(work, "checkout", "--quiet", "lane/a");
  sh(work, "commit", "--quiet", "--amend", "-m", "add a.txt, reworded");
  const rewritten = sh(work, "rev-parse", "HEAD");
  sh(work, "checkout", "--quiet", `team/${RUN}`);
  const second = await pushSessionPr({ cwd: work, note: "proof", branch: "lane/a", run: h.run });
  assert.deepEqual({ branch: second.branch, previous: second.previous, supersedes: second.supersedes }, { branch: `team/${RUN}--lane-a-r1`, previous: `team/${RUN}--lane-a`, supersedes: first.url });
  assert.equal(sh(origin, "rev-parse", `refs/heads/team/${RUN}--lane-a`), old);
  assert.equal(sh(origin, "rev-parse", `refs/heads/team/${RUN}--lane-a-r1`), rewritten);
});

test("request_pr with branch refuses a worktree that is not on a team/<run> branch, and a protected or unknown branch", async (t) => {
  const { work } = repo(t);
  const h = host();
  await assert.rejects(pushSessionPr({ cwd: work, branch: "main", run: h.run }), /refusing to push main: the operator lands it/);
  await assert.rejects(pushSessionPr({ cwd: work, branch: "lane/none", run: h.run }), /refusing to push lane\/none: no such local branch/);
  sh(work, "checkout", "--quiet", "-b", "feat/solo");
  await assert.rejects(pushSessionPr({ cwd: work, branch: "lane/a", run: h.run }), /not a team\/<run id> branch/);
  assert.equal(h.calls.some((c) => c[1] === "push" || c[2] === "create"), false);
});

test("request_pr with branch fails rather than posting the operator card when no runner owns the session", async () => {
  const result = await requestSessionPr({ project: "demo", peer: "claude", session: "0123456789abcdef" }, "proof", { owned: false, branch: "lane/a" });
  assert.equal(result.status, "failed");
  assert.match(result.why, /request_pr branch lane\/a needs the runner that owns this session/);
});

test("a sandbox clone's lane branch lands on the host repo as the PR branch, rebased or not", async (t) => {
  const { root, work } = repo(t);
  const state = join(root, "openshell.json");
  writeFileSync(state, JSON.stringify({ sandboxes: [{ name: "box", phase: "Ready", labels: {} }] }));
  const env = { ...process.env, FAKE_OPENSHELL_STATE: state, FAKE_OPENSHELL_ROOT: join(root, "sandboxes") };
  const box = join(root, "sandboxes", "box");
  // The sandbox's uploaded git, as the real tools folder carries it.
  mkdirSync(join(box, "tools", "bin"), { recursive: true });
  symlinkSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(box, "tools", "bin", "git"));
  symlinkSync(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), join(box, "tools", "git-core"));
  const clone = join(box, "work", "work");
  execFileSync("git", ["clone", "--quiet", "--branch", `team/${RUN}`, work, clone], { stdio: "ignore" });
  sh(clone, "checkout", "--quiet", "-b", "lane/c", "origin/main");
  const first = commit(clone, "c.txt");
  sh(clone, "checkout", "--quiet", `team/${RUN}`);
  const args = { openshell: OPENSHELL, env, exec: makeExec(OPENSHELL, env), sandbox: "box", cwd: work, log: () => {}, landing: { label: "t", trailer: "" } };
  const target = `team/${RUN}--lane-c`;
  assert.equal(await landSandboxBranch({ ...args, branch: { name: "lane/c", target } }), first);
  assert.equal(sh(work, "rev-parse", `refs/heads/${target}`), first);
  // A rebase in the sandbox moves the host ref too; origin is protected by the push, which never forces.
  sh(clone, "checkout", "--quiet", "lane/c");
  sh(clone, "-c", "user.name=t", "commit", "--quiet", "--amend", "-m", "add c.txt again");
  const second = sh(clone, "rev-parse", "HEAD");
  assert.equal(await landSandboxBranch({ ...args, branch: { name: "lane/c", target } }), second);
  assert.equal(sh(work, "rev-parse", `refs/heads/${target}`), second);
  assert.equal(sh(work, "rev-parse", "--abbrev-ref", "HEAD"), `team/${RUN}`);
  await assert.rejects(landSandboxBranch({ ...args, branch: { name: "lane/missing", target: `team/${RUN}--x` } }), /the sandbox clone has no branch lane\/missing/);
});

test("the runner gets request_pr's branch: a session whose worktree is not on team/<run> is refused naming the lane", async (t) => {
  const h = host();
  const { cfg, runner } = await lab(t, { watch: true, landRun: h.run });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  await idle(runner, session);
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: session.split("#")[1] }, "proof", { owned: true, branch: "lane/a", seconds: 20 });
  assert.equal(result.status, "failed");
  assert.match(result.why, /refusing to push lane\/a: this session's worktree is on .+, not a team\/<run id> branch/);
  assert.equal(h.calls.some((c) => c[1] === "push" || c[2] === "create"), false);
});
