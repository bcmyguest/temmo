import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { formatRecord } from "../harness-core/verify.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "harness-core/bin/harness.mjs");
const SHA = "e".repeat(40);
const OTHER = "f".repeat(40);
const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

// A fake gh on PATH: answers gate's facts from fixture files in its dir.
function fakeGh(fx) {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-gate-sha-"));
  dirs.push(dir);
  const gh = path.join(dir, "gh");
  writeFileSync(gh, `#!/bin/sh
FX="${dir}"
case "$1 $2" in
  "pr view") cat "$FX/view.json" ;;
  "pr checks") cat "$FX/checks.json" ;;
  "repo view") echo "o/r" ;;
  *) case "$*" in
       *"commits/"*"/statuses"*) cat "$FX/statuses.json" ;;
       *"/files?per_page"*) echo '{"path":"docs/a.md","status":"modified","additions":1,"deletions":0,"patch":"+x"}' ;;
       *"/git/ref/heads/main"*) echo ${"b".repeat(40)} ;;
       *"/contents/.harness/risk.yaml"*) cat "${ROOT}/.harness/risk.yaml" ;;
       *) echo ok ;;
     esac ;;
esac
`);
  chmodSync(gh, 0o755);
  for (const [name, value] of Object.entries(fx)) writeFileSync(path.join(dir, name), JSON.stringify(value));
  return dir;
}

function gate(dir, args) {
  return spawnSync(process.execPath, [BIN, "gate", "7", "--sha", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
}

const body = formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "prek run" });
const view = (head) => ({ body, headRefOid: head, baseRefName: "main", changedFiles: 1, additions: 1, deletions: 0, files: [{ path: "docs/a.md" }] });
const green = [{ name: "test", bucket: "pass" }];
const passed = [{ id: 1, context: "harness/review", state: "success", description: "risk low: reviewed" }];

test("harness gate --sha answers exit 20 when the PR head moved after the caller looked", () => {
  const dir = fakeGh({ "view.json": view(OTHER), "checks.json": green, "statuses.json": passed });
  const r = gate(dir, [SHA, "--json"]);
  assert.equal(r.status, 20, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.sha, OTHER);
  assert.equal(out.action, "wait");
  assert.match(out.reason, /moved after you looked/);
});

test("harness gate --sha merges when the head is still the one the caller looked at", () => {
  const dir = fakeGh({ "view.json": view(SHA), "checks.json": green, "statuses.json": passed });
  const r = gate(dir, [SHA, "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).action, "merge");
});
