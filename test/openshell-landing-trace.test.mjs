// The OpenShell session trace is a checked-in doc: docs/development.md holds it, and every file and code marker it cites
// must still exist, so a rename shows up here rather than as a stale trace.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const HEADING = "### OpenShell session commits: from the sandbox to the host branch";

// The steps of the trace, each with the file it lives in and a marker that file must still contain.
const CITED = [
  ["lib/sessions/launch.ts", "START_PLACES"],
  ["runner/runner.ts", "SANDBOX_GIT_NOTE"],
  ["runner/runner.ts", "from the sandbox on"],
  ["runner/runner.ts", "not copied to the host worktree yet"],
  ["runner/runner.ts", "pr-request"],
  ["runner/adapters/cli-sandbox.ts", "createClaudeSandbox"],
  ["lib/sandbox-claims.ts", "createClaimLedger"],
  ["lib/sandbox-claims.ts", "claimableRecord"],
  ["lib/sandbox-claims.ts", "commitsOnly"],
  ["lib/sandbox-claims.ts", "lacks host commit"],
  ["lib/surfaces/ops.ts", "requestPullRequest"],
  ["lib/sandbox-pr.ts", "requestSessionPr"],
  ["lib/sandbox-pr.ts", "pushSessionPr"],
  ["lib/sandbox-pr.ts", "refuseLanded"],
  ["lib/land.ts", "requestLand"],
  ["test/openshell-turn-landing.test.mjs", "a plain OpenShell session's commits land"],
];

async function section() {
  const dev = await readFile(`${root}docs/development.md`, "utf8");
  const start = dev.indexOf(HEADING);
  assert.notEqual(start, -1, `missing ${HEADING}`);
  const body = dev.indexOf("\n", start) + 1;
  const next = dev.slice(body).search(/^#{1,3} /m);
  return dev.slice(start, next === -1 ? undefined : body + next);
}

test("development.md traces an OpenShell session's commits from the sandbox to the host branch", async () => {
  const text = await section();
  for (const [file] of CITED) assert.ok(text.includes(`\`${file}\``), `the trace does not name ${file}`);
});

test("every file the trace cites exists and still holds the code marker it names", async () => {
  for (const [file, marker] of CITED) {
    const source = await readFile(`${root}${file}`, "utf8");
    assert.ok(source.includes(marker), `${file} no longer contains ${JSON.stringify(marker)}`);
  }
});

test("the trace lists each failure state with the message the user sees", async () => {
  const text = await section();
  for (const state of ["no commits", "dirty tree", "two sessions", "lacks host commit", "not copied to the host worktree yet", "landed"]) {
    assert.ok(text.toLowerCase().includes(state), `failure state missing from the trace: ${state}`);
  }
});
