// A runner-owned request_pr: the runner opens the PR with the whole body, summary then note, not the old 500-character
// note cap (lib/sandbox-pr.ts PR_BODY_MAX, runner/runner.ts openSessionPr).
import test from "node:test";
import assert from "node:assert/strict";
import { execRun } from "../lib/land.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { PR_NOTE_MAX, PR_SUMMARY_MAX, prBody, requestPullRequest } from "../lib/sandbox-pr.ts";
import { git, idle, lab } from "./helpers/sandbox-lab.mjs";

const PR_URL = "https://github.com/acme/demo/pull/9";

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

test("the runner opens the PR with the full summary and note, past the old 500-character note cap", async (t) => {
  const host = fakeHost();
  const { cfg, runner } = await lab(t, { watch: true, landRun: host.run });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  const label = session.split("#")[1];
  const worktree = readOwned(cfg, label).cwd;
  const branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
  await idle(runner, session);
  const summary = "S".repeat(PR_SUMMARY_MAX - 1) + ".";
  const note = "N".repeat(PR_NOTE_MAX - 4) + " end";
  const body = prBody(summary, note);
  assert.ok(body.length > PR_NOTE_MAX, "the body is longer than a note alone may be");
  const result = await requestPullRequest({ ...cfg, peer: "claude", session: label }, { summary, note, seconds: 20 }, { env: {}, owned: true });
  assert.equal(result.status, "done");
  assert.equal(result.branch, branch);
  const create = host.calls.find((c) => c[0] === "gh" && c[2] === "create");
  assert.equal(create[create.indexOf("--body") + 1], body, "the PR body keeps the summary and the end of the note");
});
