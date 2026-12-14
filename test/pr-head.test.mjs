// Every branch push from lib/ goes through lib/pr-head.ts, which writes the recorded verify on the PR a head push opens or
// moves; a failed record is reported and never fails the push.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { pushPrHead } from "../lib/pr-head.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SHA = "a".repeat(40);
const URL_ = "https://github.com/acme/demo/pull/7";
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const refused = { status: 1, stdout: "", stderr: " ! [rejected] feat/x -> feat/x (fetch first)\nerror: failed to push some refs" };

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|mjs|js)$/.test(name) ? [path] : [];
  });
}

// A git argv that pushes: the argument list starts with "push" (one line, or split across lines).
const PUSH_ARGV = /\[\s*"push"\s*,|^\s*"push",\s*$/;

test("no file in lib/ pushes a branch except lib/pr-head.ts", () => {
  const offenders = [];
  for (const file of sourceFiles(join(ROOT, "lib"))) {
    const rel = relative(ROOT, file);
    if (rel === join("lib", "pr-head.ts")) continue;
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (PUSH_ARGV.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], "push a PR head through pushPrHead, which records its verify");
});

test("a pushed head is recorded on the PR open returns, and a failed record does not fail the push", async () => {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (argv[0] === "push") return ok();
    if (argv[0] === "rev-parse") return ok(`${SHA}\n`);
    if (argv[0] === "pr" && argv[1] === "view") return { status: 1, stdout: "", stderr: "gh: no network" };
    return ok();
  };
  const head = await pushPrHead({ run, cwd: "/nowhere", from: "refs/heads/feat/x", to: "feat/x", open: async () => ({ url: URL_ }) });
  assert.equal(head.pushed.status, 0);
  assert.equal(head.target, "feat/x");
  assert.deepEqual(head.open, { url: URL_ });
  assert.equal(head.verify.ok, false);
  assert.match(head.verify.error, /gh pr view failed/);
  assert.ok(calls.some((c) => c[0] === "git" && c[1] === "push" && c[3] === "refs/heads/feat/x:refs/heads/feat/x"));
});

test("a record that throws is reported as failed; the push and its open still stand", async () => {
  const run = async (file, argv) => {
    if (argv[0] === "push") return ok();
    if (argv[0] === "rev-parse") return ok(`${SHA}\n`);
    throw new Error("spawn gh ENOENT");
  };
  const head = await pushPrHead({ run, cwd: "/nowhere", from: "HEAD", to: "team/x", open: async () => ({ url: URL_ }) });
  assert.equal(head.pushed.status, 0);
  assert.equal(head.verify.ok, false);
});

test("a refused push opens nothing and records nothing", async () => {
  const calls = [];
  const run = async (file, argv) => {
    calls.push(argv);
    return refused;
  };
  let opened = false;
  const head = await pushPrHead({ run, cwd: "/nowhere", from: "refs/heads/feat/x", to: "feat/x", open: async () => { opened = true; return { url: URL_ }; } });
  assert.notEqual(head.pushed.status, 0);
  assert.equal(opened, false);
  assert.equal(head.verify, undefined);
  assert.equal(calls.length, 1);
});

test("a rejected non-fast-forward goes to the first free <to>-r<n> when rewrites allow it, never forced", async () => {
  const pushes = [];
  const run = async (file, argv) => {
    if (argv[0] !== "push") return ok();
    pushes.push(argv);
    return argv.at(-1) === "refs/heads/feat/x:refs/heads/feat/x-r2" ? ok() : refused;
  };
  const head = await pushPrHead({ run, cwd: "/nowhere", from: "refs/heads/feat/x", to: "feat/x", rewrites: 9, open: async (target) => ({ url: URL_, target }) });
  assert.equal(head.target, "feat/x-r2");
  assert.equal(head.open.target, "feat/x-r2");
  assert.equal(pushes.length, 3);
  assert.ok(pushes.every((argv) => !argv.some((a) => a.startsWith("+") || a.includes("--force"))));
});

test("a lease pushes with force-with-lease at the sha it expects, from the given source", async () => {
  const pushes = [];
  const run = async (file, argv) => {
    pushes.push(argv);
    return ok();
  };
  await pushPrHead({ run, cwd: "/nowhere", from: "HEAD", to: "team/x", lease: SHA });
  assert.deepEqual(pushes[0], ["push", "--quiet", `--force-with-lease=refs/heads/team/x:${SHA}`, "origin", "HEAD:refs/heads/team/x"]);
});
