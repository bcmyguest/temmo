// The failure states of a session's request_pr landing (docs/threads.md#landing-from-openshell): a branch with no new
// commits, one whose commits are all in origin/main, and a sandbox clone that lacks host commits. gh and git are faked.
import test from "node:test";
import assert from "node:assert/strict";
import { refuseLanded } from "../lib/sandbox-pr.ts";
import { lacksHostCommits } from "../lib/sandbox-claims.ts";

// gh lists no PR for the branch; git fetch succeeds; git cherry prints cherryOut.
function fakeRun(cherryOut) {
  return async (file, argv) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh") return ok("[]");
    if (argv[0] === "fetch") return ok();
    if (argv[0] === "cherry") return ok(cherryOut);
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
}

test("a branch with no commits ahead of origin/main is refused, nothing to open a PR for", async () => {
  await assert.rejects(
    refuseLanded("feat/empty", { run: fakeRun(""), cwd: "/nowhere" }),
    /refusing to push feat\/empty: it has no commits ahead of origin\/main; nothing new to open a PR for/,
  );
});

test("a branch whose commits are all already in origin/main by patch-id is refused", async () => {
  await assert.rejects(
    refuseLanded("feat/landed", { run: fakeRun("- abc123\n- def456\n"), cwd: "/nowhere" }),
    /its commits are already in origin\/main/,
  );
});

test("a branch with one commit origin/main lacks is not refused", async () => {
  await refuseLanded("feat/new", { run: fakeRun("- abc123\n+ def456\n"), cwd: "/nowhere" });
});

test("a sandbox clone that lacks host commits is refused with each sha, its subject and the fix", () => {
  const message = lacksHostCommits([["0123456789abcdef0123", "fix: one"], ["fedcba9876543210fedc", "chore: two"]]);
  assert.equal(
    message,
    "lacks host commit 0123456789ab fix: one; lacks host commit fedcba987654 chore: two. Fix: rebase the sandbox onto origin/main, or have the operator push the commit",
  );
});
