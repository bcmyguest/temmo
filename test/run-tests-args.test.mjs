import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { nodeTestArgs, TEST_FILES } from "../scripts/run-tests.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("npm test's node --test argv forces exit, sets its own concurrency and keeps the caller's other args", () => {
  const argv = nodeTestArgs(3, ["--test-concurrency=8", "test/a.test.mjs"]);
  assert.ok(argv.includes("--test-force-exit"));
  assert.deepEqual(argv.filter((a) => a.startsWith("--test-concurrency")), ["--test-concurrency=3"]);
  assert.equal(argv.at(-1), "test/a.test.mjs");
});

test("npm test with no file arguments runs only *.test.mjs files, never the helpers", () => {
  assert.equal(nodeTestArgs(2, []).at(-1), TEST_FILES);
  assert.equal(nodeTestArgs(2, ["--test-name-pattern=x"]).at(-1), TEST_FILES);
  assert.ok(!nodeTestArgs(2, ["test/a.test.mjs"]).includes(TEST_FILES));
});

test("with --test-force-exit a file whose finished tests leave a handle open still ends", (t) => {
  const dir = tempDir(t, "temmo-force-exit-");
  const file = path.join(dir, "open-handle.test.mjs");
  writeFileSync(file, 'import { test } from "node:test";\ntest("leaves an interval running", () => { setInterval(() => {}, 1000); });\n');
  const run = spawnSync(process.execPath, ["--test", "--test-force-exit", "--test-global-setup=test/helpers/global-setup.mjs", file], { cwd: root, encoding: "utf8", timeout: 60_000, env: process.env });
  assert.equal(run.error, undefined, "the run ended on its own");
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
