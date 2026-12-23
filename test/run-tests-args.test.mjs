import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { failedFiles, main, nodeTestArgs, TEST_FILES, withoutFiles } from "../scripts/run-tests.mjs";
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

test("failedFiles reads each failing file from a junit report, once", () => {
  const xml = `<testsuites><testcase name="a" file="${root}test/x.test.mjs" failure="1 == 2"></testcase><testcase name="b" file="${root}test/x.test.mjs" failure="no"/>`
    + `<testcase name="c" file="${root}test/y.test.mjs"/><testcase name="test/z.test.mjs" failure="crashed"/></testsuites>`;
  assert.deepEqual(failedFiles(xml, root), ["test/x.test.mjs", "test/z.test.mjs"]);
});

// The recorded verify failed on a different timing test in each PR while the host was loaded.
test("a file that fails once and passes alone passes npm test; one that fails twice fails it", async (t) => {
  const dir = tempDir(t, "temmo-rerun-");
  const marker = path.join(dir, "ran");
  const flaky = path.join(dir, "flaky.test.mjs");
  writeFileSync(flaky, `import { test } from "node:test"; import { existsSync, writeFileSync } from "node:fs";
test("fails the first time", () => { if (!existsSync(${JSON.stringify(marker)})) { writeFileSync(${JSON.stringify(marker)}, "1"); throw new Error("load"); } });\n`);
  const broken = path.join(dir, "broken.test.mjs");
  writeFileSync(broken, `import { test } from "node:test"; test("always fails", () => { throw new Error("real"); });\n`);
  // Without NODE_TEST_CONTEXT the nested node --test exits by its own results instead of reporting to this run.
  const { NODE_TEST_CONTEXT: _context, ...outer } = process.env;
  const env = { ...outer, TEMMO_TEST_START_WAIT_MS: "0", TEMMO_TEST_CONCURRENCY: "1" };
  assert.equal(await main([flaky], env, { sampleMs: 50 }), 0);
  assert.notEqual(await main([broken], env, { sampleMs: 50 }), 0);
  assert.notEqual(await main([broken], { ...env, TEMMO_TEST_RERUN: "0" }, { sampleMs: 50 }), 0);
});

test("the serial rerun drops the shard, which would skip most of the failed files", () => {
  assert.deepEqual(withoutFiles(["--test-timeout=180000", "--test-shard=2/4", "test/a.test.mjs"]), ["--test-timeout=180000"]);
});
