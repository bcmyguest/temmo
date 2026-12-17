// The PR body is read, checked, then written back whole, so two writers of one PR can overwrite each other: a
// writer's edit made while the checks run is lost, and two records interleave. Writers on one PR run one at a time in
// this process, and a writer re-reads the body before its write and confirms its record after it.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecord, formatRecord, parseRecord } from "../harness-core/verify.mjs";
import { execRun } from "../lib/land.ts";
import { setPrNote, writeVerifyRecord } from "../lib/verify-record.ts";

const PR_URL = "https://github.com/acme/demo/pull/189";
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const HARNESS = join(dirname(dirname(fileURLToPath(import.meta.url))), "harness-core", "bin", "harness.mjs");

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "temmo-verify-race-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "--quiet", origin, work], { stdio: "ignore" });
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k, v);
  writeFileSync(join(work, "a.txt"), "a\n");
  sh(work, "add", "a.txt");
  sh(work, "commit", "--quiet", "-m", "base");
  sh(work, "push", "--quiet", "origin", "HEAD:main");
  sh(work, "checkout", "--quiet", "-b", "feat/x");
  return { work, head: () => sh(work, "rev-parse", "HEAD") };
}

// gh answers from state.body and logs each view and edit with the checkout it came from; the rest runs for real.
// onVerify runs just before the harness verify, the point where another writer's edit can land.
function fakeHost({ body = "", delayMs = 0, onVerify = () => {} } = {}) {
  const state = { body, events: [] };
  const pause = () => (delayMs ? new Promise((r) => setTimeout(r, delayMs)) : null);
  const run = async (file, argv, options = {}) => {
    if (file === "gh" && argv[1] === "view") {
      state.events.push({ kind: "view", cwd: options.cwd });
      const snapshot = state.body;
      await pause();
      return ok(JSON.stringify({ body: snapshot }));
    }
    if (file === "gh" && argv[1] === "edit") {
      await pause();
      const i = argv.indexOf("--body-file");
      state.body = i >= 0 ? readFileSync(argv[i + 1], "utf8") : argv[argv.indexOf("--body") + 1];
      state.events.push({ kind: "edit", cwd: options.cwd });
      return ok();
    }
    if (file === process.execPath && argv[0] === HARNESS) await onVerify(state);
    if (file === "git" && argv[0] === "push") return ok();
    if (file === "git" && argv[0] === "remote") return ok("https://github.com/acme/demo.git\n");
    return execRun(file, argv, options);
  };
  return { run, state };
}

async function withChecks(cmd, fn) {
  const before = process.env.HARNESS_VERIFY_CMD;
  process.env.HARNESS_VERIFY_CMD = cmd;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.HARNESS_VERIFY_CMD; else process.env.HARNESS_VERIFY_CMD = before;
  }
}

test("a PR body edit that lands while the checks run is kept next to the record", async (t) => {
  const { work, head } = repo(t);
  const sha = head();
  const { run, state } = fakeHost({
    body: "Ships the widget.\n",
    // Another writer (a second edit to the body) lands while this writer's checks run.
    onVerify: (host) => { host.body += "\n## Reviewer note\nLooks right.\n"; },
  });
  const result = await withChecks("sleep 0.2; echo checks-pass", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.deepEqual(result, { ok: true, sha, exitCode: 0 });
  assert.match(state.body, /Reviewer note\nLooks right\./, "the concurrent edit survives the record write");
  assert.equal(checkRecord(state.body, sha).ok, true);
  assert.equal(state.body.split("harness-verify:start").length, 2, "one record");
});

test("two writers of one PR run one after the other, never interleaved", async (t) => {
  const first = repo(t);
  const second = repo(t);
  writeFileSync(join(second.work, "b.txt"), "b\n");
  sh(second.work, "add", "b.txt");
  sh(second.work, "commit", "--quiet", "-m", "add b");
  const sha1 = first.head();
  assert.notEqual(sha1, second.head());
  const { run, state } = fakeHost({ body: "Ships the widget.\n", delayMs: 15 });
  const [a, b] = await withChecks("sleep 0.2; echo checks-pass", () => Promise.all([
    writeVerifyRecord({ url: PR_URL, cwd: first.work, run }),
    writeVerifyRecord({ url: PR_URL, cwd: second.work, run }),
  ]));
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(b.ok, true, JSON.stringify(b));
  // Each writer's view, edit and confirm are one run: the checkouts never alternate within the PR's events.
  const label = (cwd) => (cwd === first.work ? "A" : "B");
  const order = [];
  for (const e of state.events) if (order.at(-1) !== e.cwd) order.push(e.cwd);
  assert.equal(order.length, 2, `writers interleaved: ${state.events.map((e) => e.kind + ":" + label(e.cwd)).join(" ")}`);
  assert.equal(state.body.split("harness-verify:start").length, 2, "one record, replaced");
  assert.equal(parseRecord(state.body).sha, second.head());
  assert.match(state.body, /Ships the widget\./);
});

test("a record another writer adds while this one checks is not overwritten", async (t) => {
  const { work, head } = repo(t);
  const other = formatRecord({ sha: "1".repeat(40), exitCode: 0, output: "theirs", command: "other" });
  const { run, state } = fakeHost({
    body: "Ships the widget.\n",
    onVerify: (host) => { host.body += `\n${other}\n`; },
  });
  const result = await withChecks("sleep 0.1; echo checks-pass", () => writeVerifyRecord({ url: PR_URL, cwd: work, run }));
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.match(result.error, /not overwriting/);
  assert.equal(parseRecord(state.body).sha, "1".repeat(40), "the other writer's record is still the one on the body");
  assert.equal(state.body.includes(head()), false, "this writer did not write its record over it");
});

test("a note edit keeps the record, and a record writer running alongside never drops it", async (t) => {
  for (const noteFirst of [false, true]) {
    const { work, head } = repo(t);
    const sha = head();
    const { run, state } = fakeHost({ body: "Ships the widget.\n", delayMs: 10 });
    const seen = [];
    const host = async (file, argv, options) => {
      const out = await run(file, argv, options);
      if (file === "gh" && argv[1] === "edit") seen.push(parseRecord(state.body));
      return out;
    };
    const writer = () => writeVerifyRecord({ url: PR_URL, cwd: work, run: host });
    const note = () => setPrNote({ url: PR_URL, cwd: work, run: host, note: "npm test: 12 pass" });
    const [recorded, noted] = await withChecks("sleep 0.1; echo checks-pass", () => (noteFirst
      ? Promise.all([note(), writer()]).then(([n, r]) => [r, n])
      : Promise.all([writer(), note()])));
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    assert.equal(noted.status, 0, JSON.stringify(noted));
    const first = seen.findIndex((r) => r !== null);
    assert.ok(first >= 0, "a record was written");
    seen.slice(first).forEach((r, i) => assert.ok(r, `edit ${first + i} (noteFirst=${noteFirst}) dropped the record`));
    assert.match(state.body, /npm test: 12 pass/, "the note stays on the body");
    assert.equal(checkRecord(state.body, sha).ok, true);
  }
});
