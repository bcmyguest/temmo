// The recorded-verify CI check reads the live PR body (gh pr view), not the pull_request event payload: the payload is
// captured at push time, before request_pr or land writes the record, so the check failed "no recorded verify" on PR #328.
// The event still names the PR (--event ... --live), so the workflow line test/harness-verify.test.mjs pins is unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatRecord } from "../harness-core/verify.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "harness-core/bin/harness.mjs");
const WF = readFileSync(path.join(ROOT, ".github/workflows/recorded-verify.yml"), "utf8");
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

// A fake gh whose "pr view" prints the PR as stored in view.json.
function fakeGh(t, view) {
  const dir = tempDir(t, "harness-live-body-");
  const file = path.join(dir, "view.json");
  writeFileSync(file, JSON.stringify(view));
  writeFileSync(path.join(dir, "gh"), `#!/bin/sh\ncat "${file}"\n`);
  chmodSync(path.join(dir, "gh"), 0o755);
  return dir;
}

const check = (dir, extra = []) => spawnSync(process.execPath, [BIN, "verify", "--check", ...(extra.length ? extra : ["--pr", "328"])], {
  encoding: "utf8",
  env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
});

// A pull_request event as GitHub writes it at push time: the PR number and head, and the body before the record.
function staleEvent(dir) {
  const file = path.join(dir, "event.json");
  writeFileSync(file, JSON.stringify({ pull_request: { number: 328, body: "## Summary\n\nno record yet", head: { sha: SHA } } }));
  return file;
}

test("the recorded-verify step names the PR by its event and checks the live PR body", () => {
  assert.match(WF, /verify --check --event "\$GITHUB_EVENT_PATH" --live --wait \d+$/m);
});

test("--event --live reads the body the record was written into after the push, not the event's copy", (t) => {
  const body = `## Summary\n\n${formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "x" })}\n`;
  const dir = fakeGh(t, { body, headRefOid: SHA });
  const event = staleEvent(dir);
  const live = check(dir, ["--event", event, "--live"]);
  assert.equal(live.status, 0, live.stderr);
  assert.match(live.stdout, /passed/);
  const payload = check(dir, ["--event", event]);
  assert.equal(payload.status, 1);
  assert.match(payload.stderr, /no recorded verify/);
});

// The push starts this check before request_pr or land has run the verify and written its record (about 90 s on the
// host), and the merge sweep counted that early failure (PR #328 at f23ad3e4). --wait polls the live body until a record
// names the head.
function sequencedGh(t, views) {
  const dir = tempDir(t, "harness-live-wait-");
  views.forEach((view, i) => writeFileSync(path.join(dir, `view${i}.json`), JSON.stringify(view)));
  const count = path.join(dir, "count");
  writeFileSync(path.join(dir, "gh"), `#!/bin/sh\nn=$(cat "${count}" 2>/dev/null || echo 0)\n[ -f "${dir}/view$n.json" ] || n=${views.length - 1}\ncat "${dir}/view$n.json"\necho $((n+1)) > "${count}"\n`);
  chmodSync(path.join(dir, "gh"), 0o755);
  return dir;
}
const waitCheck = (dir, args) => spawnSync(process.execPath, [BIN, "verify", "--check", ...args], {
  encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HARNESS_VERIFY_POLL_MS: "10" },
});

test("--live --wait passes once the record for the head is written", (t) => {
  const record = formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "x" });
  const dir = sequencedGh(t, [{ body: "no record", headRefOid: SHA }, { body: formatRecord({ sha: OTHER, exitCode: 0, output: "ok", command: "x" }), headRefOid: SHA }, { body: record, headRefOid: SHA }]);
  const r = waitCheck(dir, ["--event", staleEvent(dir), "--live", "--wait", "5"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /passed/);
});

test("--live --wait gives up with the reason when no record comes, and does not wait on a failing one", (t) => {
  const none = sequencedGh(t, [{ body: "no record", headRefOid: SHA }]);
  const started = Date.now();
  const r = waitCheck(none, ["--event", staleEvent(none), "--live", "--wait", "1"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no recorded verify/);
  assert.ok(Date.now() - started >= 1000, "it waited");
  const failing = sequencedGh(t, [{ body: formatRecord({ sha: SHA, exitCode: 1, output: "boom", command: "x" }), headRefOid: SHA }]);
  const quick = Date.now();
  const f = waitCheck(failing, ["--event", staleEvent(failing), "--live", "--wait", "30"]);
  assert.equal(f.status, 1);
  assert.match(f.stderr, /failed with exit 1/);
  assert.ok(Date.now() - quick < 10_000, "a failing record at the head ends the wait");
});

test("--event --live fails a live record at another head", (t) => {
  const dir = fakeGh(t, { body: formatRecord({ sha: OTHER, exitCode: 0, output: "ok", command: "x" }), headRefOid: SHA });
  const r = check(dir, ["--event", staleEvent(dir), "--live"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /differs from the head/);
});

test("--pr passes when the live body records a passing verify at the head", (t) => {
  const body = `## Testing\n\n${formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "x" })}\n`;
  const r = check(fakeGh(t, { body, headRefOid: SHA }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /passed/);
});

test("--pr fails when the live body records a verify at another head", (t) => {
  const body = formatRecord({ sha: OTHER, exitCode: 0, output: "ok", command: "x" });
  const r = check(fakeGh(t, { body, headRefOid: SHA }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /differs from the head/);
});

test("--pr fails a passing-looking record whose checks exited non-zero", (t) => {
  const body = formatRecord({ sha: SHA, exitCode: 2, output: "boom", command: "x" });
  const r = check(fakeGh(t, { body, headRefOid: SHA }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /failed with exit 2/);
});
