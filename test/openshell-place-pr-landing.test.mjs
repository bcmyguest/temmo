// request_pr from an openshell-place session, end to end on the fake bus and fake openshell: a commit the sandbox makes
// reaches the session's host worktree branch when its turn ends, then request_pr pushes that branch and opens its PR.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readOwned } from "../lib/sessions/registry.ts";
import { execRun } from "../lib/land.ts";
import { requestPullRequest } from "../lib/sandbox-pr.ts";
import { git, idle, lab, until } from "./helpers/sandbox-lab.mjs";

const PR_URL = "https://github.com/acme/demo/pull/8";

// git and gh as request_pr runs them: push and gh are faked and recorded, other git runs for real.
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

test("an openshell-place session's sandbox commit lands on its host branch, then request_pr pushes that branch and opens its PR", async (t) => {
  const host = fakeHost();
  const { cfg, runner } = await lab(t, { watch: true, landRun: host.run });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  const label = session.split("#")[1];
  const worktree = readOwned(cfg, label).cwd;
  await idle(runner, session);
  await until(() => git(worktree, "log", "--format=%s", "-1") === "add one.txt", "the sandbox commit on the host worktree branch");
  const branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
  const state = mkdtempSync(path.join(tmpdir(), "temmo-place-pr-"));
  const env = { ...process.env, TEMMO_STATE_DIR: state };
  const result = await requestPullRequest({ ...cfg, peer: "claude", session: label }, { summary: "Lands one sandbox commit", note: "node --test: 1 pass" }, { owned: true, seconds: 20, harness: "claude", env });
  assert.equal(result.status, "done", result.why);
  assert.equal(result.url, PR_URL);
  assert.equal(result.branch, branch);
  assert.deepEqual(host.calls.find((c) => c[1] === "push"), ["git", "push", "origin", `refs/heads/${branch}:refs/heads/${branch}`]);
  const create = host.calls.find((c) => c[0] === "gh" && c[2] === "create");
  assert.ok(create, "gh pr create ran");
  assert.equal(create[create.indexOf("--body") + 1], "Lands one sandbox commit\n\nnode --test: 1 pass");
});
