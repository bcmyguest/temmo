// The openshell-place landing path is a checked-in doc: development.md traces it with file references, names each failure
// state, and every file it cites exists. The commit-to-host-branch behaviour itself is test/openshell-turn-landing.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const HEADING = "### Landing an openshell-place session";

async function section() {
  const dev = await readFile(`${root}docs/development.md`, "utf8");
  const start = dev.indexOf(HEADING);
  assert.notEqual(start, -1, `missing ${HEADING}`);
  const body = dev.indexOf("\n", start) + 1;
  const next = dev.slice(body).search(/^#{1,3} /m);
  return dev.slice(start, next === -1 ? undefined : body + next);
}

test("the landing section traces phone start, sandbox, turn-end copy, request_pr and the host branch", async () => {
  const text = await section();
  for (const step of ["phone start", "sandbox session", "commit", "request_pr", "host branch"]) {
    assert.match(text, new RegExp(step, "i"), `trace misses step: ${step}`);
  }
});

test("every file the section cites exists in the repo", async () => {
  const text = await section();
  const cited = [...new Set([...text.matchAll(/\x60((?:lib|runner|test|docs)\/[\w./-]+\.(?:ts|mjs|md))\x60/g)].map((m) => m[1]))];
  assert.ok(cited.length >= 5, `expected file references, got ${cited.length}`);
  for (const file of cited) await access(`${root}${file}`).catch(() => assert.fail(`cited file is missing: ${file}`));
});

test("the section names each failure state and what the user sees", async () => {
  const text = await section();
  for (const state of ["no commits", "dirty", "shared sandbox", "not copied to the host worktree yet", "already merged", "nothing new"]) {
    assert.match(text, new RegExp(state, "i"), `failure state missing: ${state}`);
  }
});

test("step 4 cites its real end-to-end and unit tests, and the doc no longer claims it has none", async () => {
  const text = await section();
  assert.doesNotMatch(text, /no end-to-end test/i);
  for (const file of ["test/sandbox-pr.test.mjs", "test/request-pr-merged-branch.test.mjs", "test/openshell-place-pr-landing.test.mjs"]) {
    assert.ok(text.includes(`\x60${file}\x60`), `step 4 does not cite ${file}`);
  }
});

test("the section quotes the landing notice the runner posts, word for word", async () => {
  const text = await section();
  assert.ok(text.includes("landed 1 commit from the sandbox on branch <branch>; open its PR with: temmo land request <branch>"), "landing notice text is not the runner's");
});

test("the section says whether a real OpenShell sandbox was used", async () => {
  const text = await section();
  assert.match(text, /real (OpenShell )?sandbox/i);
  assert.match(text, /fake/i);
});
