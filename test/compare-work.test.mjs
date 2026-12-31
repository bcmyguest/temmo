// What an attempt changed, read from git (lib/attempt-work.ts), and when its work is ready to read (lib/comparison.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attemptWork, isTestFile, sizeOf } from "../lib/attempt-work.ts";
import { attemptViews } from "../lib/comparison.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { chatUnder, phoneSteps } from "../web/lib/phone-history.js";
import { parseSelection, selectionHash } from "../web/lib/selection.js";
import { saveWorkOf } from "./helpers/compare-world.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const THREAD = "th_00000000000000aa";
const LABEL = "1".repeat(16);

function repo(t) {
  const dir = tempDir(t, "temmo-compare-work-");
  const root = join(dir, "repo");
  mkdirSync(root);
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "a.js"), "one\n");
  writeFileSync(join(root, "a.test.js"), 'test("old", () => {});\n');
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, root, git, base: git("rev-parse", "HEAD"), source: { root, cwd: join(dir, "wt"), label: LABEL, branch: "compare/x-1", host: false, env: process.env } };
}

test("files, lines and new tests come from the saved commit against the shared start", async (t) => {
  const { root, base, source } = repo(t);
  const sha = saveWorkOf({ root, cwd: source.cwd, label: LABEL, base, files: {
    "a.js": "one\ntwo\n", "a.test.js": 'test("old, renamed", () => {});\nit("new", () => {});\n', "tests/test_b.py": "def test_b():\n    pass\n", "package.json": "{}\n",
    "big.txt": "line\n".repeat(500),
  } });
  // An edit the agent's worktree has but no save copied out is not part of what is compared.
  writeFileSync(join(source.cwd, "a.js"), "changed later\n");
  const { commit, diff } = await attemptWork(base, source);
  assert.equal(commit, sha);
  const size = sizeOf(diff);
  assert.deepEqual([size.files.length, size.added, size.removed, size.newTests, size.testFiles, size.checkFiles], [5, 506, 1, 2, 2, ["package.json"]]);
  const big = size.files.find((file) => file.path === "big.txt");
  assert.deepEqual([big.folded, big.patch, big.added], [true, undefined, 500]);
});

test("work is still read from its branch once the session and its worktree are gone, and its loss is said", async (t) => {
  const { root, git, base, source } = repo(t);
  const sha = saveWorkOf({ root, cwd: source.cwd, label: LABEL, base, files: { "a.js": "two\n" } });
  git("branch", source.branch, sha);
  git("update-ref", "-d", "refs/temmo/saved/" + LABEL);
  rmSync(source.cwd, { recursive: true });
  assert.equal((await attemptWork(base, source)).commit, sha);
  git("branch", "-D", source.branch);
  await assert.rejects(attemptWork(base, source), /no longer on this machine/);
});

test("a session without a sandbox shows its uncommitted and new files", async (t) => {
  const { root, base, source } = repo(t);
  execFileSync("git", ["worktree", "add", "-q", "--detach", source.cwd, base], { cwd: root });
  appendFileSync(join(source.cwd, "a.js"), "two\n");
  writeFileSync(join(source.cwd, "new.js"), "x\n");
  const { diff } = await attemptWork(base, { ...source, host: true });
  assert.deepEqual(sizeOf(diff).files.map((file) => file.path), ["a.js", "new.js"]);
});

test("test files are told from the paths that only look like them", () => {
  for (const path of ["test/a.js", "src/__tests__/a.ts", "a.test.mjs", "a_test.go", "tests/x.py", "test_a.py", "UserTest.java"]) assert.ok(isTestFile(path), path);
  for (const path of ["src/latest.js", "contest/a.js", "attestation.go", "src/testing.ts"]) assert.ok(!isTestFile(path), path);
});

test("a finished attempt waits for its work to leave the sandbox, and says when it could not", (t) => {
  const cfg = { stateDir: tempDir(t, "temmo-compare-state-"), project: "p" };
  const row = { n: 1, harness: "claude", name: "Claude", branch: "compare/x-1", state: "started" };
  const ended = 1_000_000;
  const phase = (fields, now) => {
    writeOwned(cfg, { v: 1, address: "claude#" + LABEL, peer: "claude", harness: "claude", label: LABEL, session: LABEL, project: "p", cwd: "/x", attempt: { of: THREAD, n: 1 }, place: "openshell", status: "idle", approvals: [], lastTurnAt: ended, lastReport: { outcome: "success", text: "" }, ...fields });
    const [view] = attemptViews(cfg, { thread: THREAD, project: "p", attempts: [row] }, false, now);
    return [view.phase, view.unsaved];
  };
  assert.deepEqual(phase({}, ended + 1000), ["saving", undefined]);
  assert.deepEqual(phase({ saved: { at: ended - 5 } }, ended + 1000), ["saving", undefined]);
  assert.deepEqual(phase({ saved: { at: ended + 5 } }, ended + 1000), ["finished", undefined]);
  assert.deepEqual(phase({ saveFailed: { at: ended + 5, reason: "disk full" } }, ended + 1000), ["finished", "disk full"]);
  assert.deepEqual(phase({}, ended + 120_000), ["finished", undefined]);
  assert.deepEqual(phase({ place: "worktree" }, ended + 1000), ["finished", undefined]);
});

test("the comparison's tabs are one step over their thread on a phone", () => {
  const thread = `project=p&level=thread&thread=${THREAD}`;
  assert.equal(selectionHash(parseSelection(thread + "&tab=code")), thread + "&tab=code");
  assert.equal(parseSelection(thread + "&tab=diff").tab, "chat");
  assert.equal(chatUnder(thread + "&tab=code"), thread);
  assert.deepEqual(phoneSteps(thread + "&tab=compare", thread + "&tab=code"), [["replace", thread + "&tab=code"]]);
  assert.deepEqual(phoneSteps(thread + "&tab=code", thread, thread), [["back", thread]]);
});
