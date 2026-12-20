// A dirty host checkout stops every deploy, and lib/land-cli.ts publishes a repeated skip only once. So the skip line
// has to name the files: on 2026-12-20 three uncommitted files held the whole delivery pipeline for hours with
// `deployed` frozen and the operator given only "the host checkout has local changes" to act on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tempDir } from "./helpers/tmp.mjs";
import { deployHost } from "../lib/land.ts";

const OLD = "0123456789abcdef0123456789abcdef01234567";
const NEW = "89abcdef0123456789abcdef0123456789abcdef";

// A run() that answers the git commands deployHost makes before it decides to skip, with a given dirty listing.
function hostRun({ dirty = "", branch = "main", head = OLD, remote = NEW } = {}) {
  const result = (stdout) => ({ status: 0, stdout, stderr: "" });
  return async (file, argv) => {
    const line = [file, ...argv].join(" ");
    if (file === "git" && argv[0] === "rev-parse" && argv[1] === "HEAD") return result(head + "\n");
    if (file === "git" && argv[0] === "symbolic-ref") return result(branch + "\n");
    if (file === "git" && argv[0] === "status") return result(dirty);
    if (file === "git" && argv[0] === "rev-parse") return result(remote + "\n");
    if (file === "git" && argv[0] === "fetch") return result("");
    if (file === "git" && argv[0] === "merge") return result("");
    if (file === "git" && argv[0] === "log") return result("");
    throw new Error(`unexpected command: ${line}`);
  };
}

test("a dirty checkout's skip names the files, so the operator knows what to commit or stash", async (t) => {
  const stateDir = tempDir(t, "deploy-skip-");
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const result = await deployHost({
    run: hostRun({ dirty: " M runner/adapters/cursor.mjs\n M runner/runner.ts\n M runner/types.d.ts\n" }),
    hostCheckout: "/host", env: { TEMMO_STATE_DIR: stateDir }, nodePath: process.execPath, npm: ["npm"],
  });
  assert.equal(result.status, "skipped");
  for (const file of ["runner/adapters/cursor.mjs", "runner/runner.ts", "runner/types.d.ts"]) {
    assert.match(result.line, new RegExp(file.replace(/\./g, "\\.")), `the line names ${file}: ${result.line}`);
  }
  assert.match(result.line, /^skipped: the host checkout has local changes: /);
});

test("a clean checkout does not skip for local changes", async (t) => {
  const stateDir = tempDir(t, "deploy-clean-");
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const result = await deployHost({
    run: hostRun({ dirty: "" }),
    hostCheckout: "/host", env: { TEMMO_STATE_DIR: stateDir }, nodePath: process.execPath, npm: ["npm"],
    // The build is not reached in this test's scope; a clean tree proceeds past the dirty check and fails later.
  }).catch((error) => ({ status: "threw", line: String(error) }));
  assert.equal(result.status === "skipped" && /local changes/.test(result.line ?? ""), false, `a clean tree is not skipped for local changes: ${JSON.stringify(result)}`);
});
