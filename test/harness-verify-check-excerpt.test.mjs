// The recorded-verify CI log shows what failed in a failing record, not only its exit code: the CI log tail is what
// reaches a sandboxed author, who has no gh to read the record in the PR body (PR #328).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { formatRecord, recordExcerpt } from "../harness-core/verify.mjs";

const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), "harness-core", "bin", "harness.mjs");
const SHA = "a".repeat(40);
const OUTPUT = ["lint.....Passed", "npm test.....Failed", ...Array.from({ length: 200 }, (_, i) => `ok ${i} passing line`), "✖ failing tests:", "✖ config reads the default url (3ms)", "  AssertionError: expected http://127.0.0.1:8794"].join("\n");

function check(t, body) {
  const dir = mkdtempSync(join(tmpdir(), "harness-check-excerpt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "body.md");
  writeFileSync(file, body);
  return spawnSync(process.execPath, [BIN, "verify", "--check", "--body-file", file, "--sha", SHA], { encoding: "utf8" });
}

test("recordExcerpt keeps the failed hooks and the tail of the recorded output", () => {
  const excerpt = recordExcerpt(`intro\n\n${formatRecord({ sha: SHA, exitCode: 1, output: OUTPUT, command: "prek" })}\n`);
  assert.match(excerpt, /^npm test\.+Failed$/m);
  assert.doesNotMatch(excerpt, /lint\.+Passed/);
  assert.doesNotMatch(excerpt, /ok 10 passing line/);
  assert.ok(excerpt.endsWith("  AssertionError: expected http://127.0.0.1:8794"), excerpt);
  assert.equal(recordExcerpt("no record"), "");
});

test("recordExcerpt names every failing test even when stack traces fill the tail", () => {
  const stack = Array.from({ length: 40 }, (_, i) => `        at frame${i} (node:internal/test_runner/test:${i})`);
  const output = ["npm test.....Failed", "✔ fine (1ms)", "✖ failing tests:", "", "test at test/pi-openshell.test.mjs:41:1",
    "✖ the policy opens only its port (2ms)", "  AssertionError: lists differ", ...stack,
    "test at test/tla-tie.test.mjs:47:1", "✖ danger local warns on base..head commits only (63ms)", "  TypeError: bad message", ...stack].join("\n");
  const excerpt = recordExcerpt(formatRecord({ sha: SHA, exitCode: 1, output, command: "prek" }));
  for (const line of ["test at test/pi-openshell.test.mjs:41:1", "✖ the policy opens only its port (2ms)", "test at test/tla-tie.test.mjs:47:1", "✖ danger local warns on base..head commits only (63ms)", "  AssertionError: lists differ", "  TypeError: bad message"]) {
    assert.ok(excerpt.split("\n").includes(line), `${line} in:\n${excerpt}`);
  }
  assert.doesNotMatch(excerpt, /✔ fine/);
  assert.ok(excerpt.length <= 2000);
});

test("recordExcerpt keeps an assertion message's lines up to the stack, so a failed command's output shows", () => {
  const output = ["npm test.....Failed", "✖ failing tests:", "", "test at test/tla-tie.test.mjs:47:1",
    "✖ danger local warns on base..head commits only and fails on a broken map (63ms)",
    "  AssertionError [ERR_ASSERTION]: env: 'node': No such file or directory", "  ", "  1 !== 0", "",
    "      at TestContext.<anonymous> (file:///w/test/tla-tie.test.mjs:72:10)", "      at Test.runInAsyncScope (node:async_hooks:214:14)"].join("\n");
  const lines = recordExcerpt(formatRecord({ sha: SHA, exitCode: 1, output, command: "prek" })).split("\n");
  assert.ok(lines.includes("  AssertionError [ERR_ASSERTION]: env: 'node': No such file or directory"), lines.join("\n"));
  assert.ok(lines.includes("  1 !== 0"), lines.join("\n"));
  assert.ok(!lines.some((line) => /^\s+at /.test(line)), lines.join("\n"));
});

test("verify --check on a failing record prints what failed, then the reason last", (t) => {
  const r = check(t, formatRecord({ sha: SHA, exitCode: 1, output: OUTPUT, command: "prek" }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /✖ config reads the default url/);
  const lines = r.stderr.trim().split("\n");
  assert.equal(lines.at(-1), `harness verify: recorded verify at ${SHA} failed with exit 1`);
  assert.equal(lines.at(-2), "  AssertionError: expected http://127.0.0.1:8794");
});

test("verify --check on a passing record or a missing one prints no excerpt", (t) => {
  const ok = check(t, formatRecord({ sha: SHA, exitCode: 0, output: "all good", command: "prek" }));
  assert.equal(ok.status, 0);
  assert.equal(ok.stderr, "");
  const none = check(t, "no record here");
  assert.equal(none.status, 1);
  assert.equal(none.stderr.trim().split("\n").length, 1);
});
