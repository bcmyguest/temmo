// The landing failure states in docs/threads.md#landing-from-openshell that no other test pins: a branch with no commits
// ahead of origin/main, and request_pr from a sandbox whose tree is dirty (only the commit goes up). gh and git push are
// faked; the sandbox is the fake OpenShell (no real sandbox runs here).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execRun } from "../lib/land.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { refuseLanded, requestSessionPr } from "../lib/sandbox-pr.ts";
import { git, idle, lab } from "./helpers/sandbox-lab.mjs";
import path from "node:path";

const PR_URL = "https://github.com/acme/demo/pull/8";

// gh lists no PR for the branch; git fetch succeeds; git cherry prints cherryOut.
function fakeCherry(cherryOut) {
  return async (file, argv) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh") return ok("[]");
    if (argv[0] === "fetch") return ok();
    if (argv[0] === "cherry") return ok(cherryOut);
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
}

// gh and git push are faked as in sandbox-pr.test.mjs; other git runs for real.
function fakeHost() {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh" && argv[0] === "pr" && argv[1] === "list") return ok("[]");
    if (file === "gh" && argv[0] === "pr" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (file === "gh") return ok();
    if (argv[0] === "push") return ok();
    if (argv[0] === "log" && argv.some((a) => a.startsWith("refs/remotes/origin/main.."))) return ok("add one.txt\n");
    return execRun(file, argv, options);
  };
  return { run, calls };
}

test("a branch with no commits ahead of origin/main is refused, nothing to open a PR for", async () => {
  const run = fakeCherry("");
  await assert.rejects(
    refuseLanded("feat/empty", { run, cwd: "/nowhere" }),
    /refusing to push feat\/empty: it has no commits ahead of origin\/main; nothing new to open a PR for/,
  );
});

test("request_pr from a sandbox with an uncommitted file pushes only the commit, and the host tree gets no loose edit", async (t) => {
  const host = fakeHost();
  const { cfg, runner } = await lab(t, { watch: true, landRun: host.run });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt\nloose scratch.txt", place: "openshell", system: false });
  const label = session.split("#")[1];
  const worktree = readOwned(cfg, label).cwd;
  const branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
  await idle(runner, session);
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: label }, "node --test: 1 pass", { owned: true, seconds: 20 });
  assert.deepEqual({ status: result.status, url: result.url, branch: result.branch }, { status: "done", url: PR_URL, branch });
  assert.equal(git(worktree, "log", "--format=%s", "-1"), "add one.txt", "the committed work is on the pushed branch");
  assert.equal(existsSync(path.join(worktree, "scratch.txt")), false, "the uncommitted file never reaches the host worktree");
  assert.equal(git(worktree, "status", "--porcelain"), "");
  assert.deepEqual(host.calls.find((c) => c[1] === "push"), ["git", "push", "origin", `refs/heads/${branch}:refs/heads/${branch}`]);
});
