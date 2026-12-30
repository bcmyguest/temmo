import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { nodeTestArgs } from "../scripts/run-tests.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The argv and env npm test itself runs node --test with: no context tying a nested run to this one, an isolated HOME,
 * and a closed pg port (test/hermetic-git.test.mjs's trick) so the nested global setup skips the suite's shared
 * database — on CI it is up, and this isolated HOME holds no pg password for it. */
function npmTestEnv(t) {
  const home = tempDir(t, "temmo-results-home-");
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  return { ...env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_PG_PORT: "1" };
}

/** Files of fast synchronous tests: each finishes in one burst, the shape whose tail --test-force-exit dropped. */
function writeFastFiles(t, count, perFile) {
  const dir = tempDir(t, "temmo-results-");
  const files = [];
  for (let f = 0; f < count; f++) {
    const file = path.join(dir, `f${f}.test.mjs`);
    const body = Array.from({ length: perFile }, (_, i) => `test("t${i}", () => {});`).join("\n");
    writeFileSync(file, `import { test } from "node:test";\n${body}\n`);
    files.push(file);
  }
  return files;
}

// --test-force-exit ends a test file's process the moment its tests finish. When a file's tests finish in one
// synchronous burst, the runner's last result lines are still queued on stdout and the exit drops them: npm test
// reported 5,009 of 5,014 tests on the same code and still exited 0. Every file must report all of its tests.
test("npm test's node --test reports every test of every file, not only those flushed before the exit", (t) => {
  const files = writeFastFiles(t, 8, 150);
  const env = npmTestEnv(t);
  // One losing run is the fault; repeat so a loaded host cannot hide it behind a lucky flush.
  for (let run = 0; run < 5; run++) {
    const result = spawnSync(process.execPath, nodeTestArgs(4, files), { cwd: root, encoding: "utf8", timeout: 120_000, env });
    assert.equal(result.error, undefined, `run ${run}: the run ended on its own`);
    assert.equal(result.status, 0, `run ${run}: ${result.stdout}${result.stderr}`);
    const reported = Number([...result.stdout.matchAll(/tests (\d+)/g)].at(-1)?.[1]);
    assert.equal(reported, 8 * 150, `run ${run} dropped the tail of a file's results: npm test saw ${reported} of ${8 * 150}`);
  }
});

// The exit the results depend on is also the one that ends a file whose tests leave a handle open (#414); that
// protection must survive however the flush is arranged.
test("a file whose finished tests leave a handle open still ends under npm test's argv", (t) => {
  const dir = tempDir(t, "temmo-results-open-");
  const file = path.join(dir, "open-handle.test.mjs");
  writeFileSync(file, 'import { test } from "node:test";\ntest("leaves an interval running", () => { setInterval(() => {}, 1000); });\n');
  const result = spawnSync(process.execPath, nodeTestArgs(1, [file]), { cwd: root, encoding: "utf8", timeout: 60_000, env: npmTestEnv(t) });
  assert.equal(result.error, undefined, "the run ended on its own");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /tests 1\b/, result.stdout);
});
