import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { baseRules, changedLines, decide, floor, gatherFacts, loadRules, parseRiskFile } from "../harness-core/risk.mjs";
import { formatRecord } from "../harness-core/verify.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "harness-core/bin/harness.mjs");
const RISK = readFileSync(path.join(ROOT, ".harness/risk.yaml"), "utf8");
const RULES = loadRules(RISK);
const HEAD = "e".repeat(40);
const BASE = "b".repeat(40);
const LAX = "areas:\n  any:\n    level: low\n    why: nothing matters\n    paths:\n      - \"**\"\n";

/** One changed file with a patch that matches its counts. */
function change(file, { added = ["const a = 1;"], removed = [], status = "modified", oldPath } = {}) {
  const patch = ["@@ -1 +1 @@", ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n");
  return { path: file, status, additions: added.length, deletions: removed.length, patch, ...(oldPath ? { oldPath } : {}) };
}
const rate = (...changes) => floor({ files: changes.map((c) => c.path), changes }, RULES);
const lines = (n) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`);

test("each area rates its files high and says why in words", () => {
  const cases = [
    [".github/workflows/tests.yml", /decide what merges without you/],
    ["harness-core/verify.mjs", /decide what merges without you/],
    [".harness/risk.yaml", /decide what merges without you/],
    ["lib/verify-record.ts", /decide what merges without you/],
    ["web/app/api/x/route.js", /who may approve, sign in or see secrets/],
    ["web/proxy.js", /who may approve, sign in or see secrets/],
    ["lib/bus.ts", /who may approve, sign in or see secrets/],
    ["runner/adapters/codex.ts", /sandboxed agent can reach/],
    ["web/.gitattributes", /decide what merges without you/],
    ["lib/sandbox.ts", /sandboxed agent can reach/],
    ["lib/verify-refresh.ts", /decide what merges without you/],
    ["lib/thread-branch.ts", /decide what merges without you/],
    ["lib/factory-board.ts", /who may approve, sign in or see secrets/],
    ["lib/questions.ts", /who may approve, sign in or see secrets/],
    ["lib/mode.ts", /who may approve, sign in or see secrets/],
    ["scripts/temmo-bus.mjs", /who may approve, sign in or see secrets/],
    ["lib/approvals.ts", /who may approve, sign in or see secrets/],
    ["web/server/auth.ts", /who may approve, sign in or see secrets/],
    ["lib/builder/policy.ts", /sandboxed agent can reach/],
    ["lib/prune.ts", /deleted from your worktrees/],
    ["deploy/temmo-runner.service", /installed or runs by itself on users' machines/],
    ["hooks/hooks.json", /installed or runs by itself on users' machines/],
    ["package-lock.json", /which dependencies it installs/],
    ["tools/build-package.mjs", /what the npm package ships/],
  ];
  for (const [file, why] of cases) {
    const f = rate(change(file));
    assert.equal(f.level, "high", file);
    assert.match(f.why, why, file);
    assert.ok(f.why.includes(file), `${file} is named`);
  }
});

test("a dangerous line makes an ordinary file high, added or removed; other lines leave it medium", () => {
  assert.equal(rate(change("lib/panel.ts")).level, "medium");
  const cases = [
    ["rmSync(dir, { recursive: true });", /deletes files, branches or worktrees/],
    ['git(["worktree", "remove", dir]);', /deletes files, branches or worktrees/],
    ["await sql`ALTER TABLE events ADD COLUMN x int`;", /database table/],
    ['const START_PLACE = "folder";', /starts inside a sandbox/],
    ["return { verified: operator || body.verified };", /what an agent or a web request may do/],
    ['mode = "full-access";', /what an agent or a web request may do/],
  ];
  for (const [line, why] of cases) {
    for (const side of [{ added: [line] }, { added: [], removed: [line] }]) {
      const f = rate(change("lib/panel.ts", side));
      assert.equal(f.level, "high", line);
      assert.match(f.why, why);
    }
  }
});

test("removing a request check is high; adding one is not", () => {
  const line = "assertSameOrigin(request, allowedOrigin);";
  assert.equal(rate(change("web/server/ui.ts", { added: [], removed: [line] })).level, "high");
  assert.equal(rate(change("web/server/ui.ts", { added: [line] })).level, "medium");
});

test("size counts product code only, gives at most medium, and names what it left out", () => {
  const big = rate(change("web/src/card.tsx", { added: lines(5000) }));
  assert.equal(big.level, "medium");
  assert.match(big.why, /large: 5000 changed lines of code/);
  const small = rate(change("web/src/card.tsx", { added: lines(299) }), change("test/card.test.mjs", { added: lines(2000) }), change("docs/ui.md", { added: lines(900) }));
  assert.equal(small.level, "low");
  const counted = rate(change("web/src/card.tsx", { added: lines(300) }), change("docs/ui.md", { added: lines(900) }));
  assert.match(counted.why, /not counted: 900 docs/);
});

test("a file that moves out of an uncounted folder counts toward size", () => {
  const f = rate(change("web/src/big.ts", { oldPath: "docs/big.ts", status: "renamed", added: lines(400) }));
  assert.match(f.why, /large: 400/);
});

test("uncounted kinds still pass the path rules", () => {
  assert.equal(rate(change("deploy/README.md")).level, "high");
  assert.equal(rate(change("package-lock.json")).level, "high");
});

test("removing, moving away or switching off a test case is high", () => {
  const cases = [
    change("test/a.test.mjs", { added: [], removed: ['test("keeps the file", () => {'] }),
    change("test/a.test.mjs", { added: [], removed: lines(3), status: "removed" }),
    { path: "test/a.mjs", oldPath: "test/a.test.mjs", status: "renamed", additions: 0, deletions: 0 },
    { path: "test/a.test.js", oldPath: "test/a.test.mjs", status: "renamed", additions: 0, deletions: 0 },
    { path: "lib/a.test.mjs", oldPath: "test/a.test.mjs", status: "renamed", additions: 0, deletions: 0 },
    change("test/a.test.mjs", { added: ['test.skip("keeps the file", () => {'], removed: ['test("keeps the file", () => {'] }),
    change("test/a.test.mjs", { added: ['test("keeps the file", { skip: true }, () => {'], removed: ['test("keeps the file", () => {'] }),
    { path: "test/a.test.mjs", status: "modified", additions: 0, deletions: 900 },
  ];
  for (const c of cases) assert.equal(rate(c).level, "high", JSON.stringify(c));
  // A new case in another file does not pay for the lost one.
  assert.equal(rate(cases[0], change("test/b.test.mjs", { added: ['test("true is true", () => {'] })).level, "high");
});

test("adding, renaming or conditionally skipping a test case stays low", () => {
  assert.equal(rate(change("test/a.test.mjs", { added: ['test("new", () => {'], status: "added" })).level, "low");
  assert.equal(rate(change("test/a.test.mjs", { added: ['test("b", () => {'], removed: ['test("a", () => {'] })).level, "low");
  assert.equal(rate(change("test/a.test.mjs", { added: ['test("b", { skip: !chrome && "no Chrome" }, () => {'] })).level, "low");
});

test("a rename or a deletion counts at the old path", () => {
  assert.equal(rate({ path: "docs/old.ts", oldPath: "lib/land.ts", status: "renamed", additions: 0, deletions: 0 }).level, "high");
  assert.equal(rate(change("lib/approvals.ts", { status: "removed", added: [], removed: ["x"] })).level, "high");
});

test("a patch GitHub leaves out or cuts short counts as holding every dangerous line", () => {
  for (const patch of [undefined, "@@ -1 +1 @@\n+one"]) {
    const c = { path: "lib/panel.ts", status: "modified", additions: 4000, deletions: 0, patch };
    assert.equal(changedLines(c), null);
    assert.equal(rate(c).level, "high");
  }
});

test("floor is high when the file list is cut or the rules cannot be read", () => {
  assert.equal(floor({ files: [], changes: [], truncated: true }, RULES).level, "high");
  const f = floor({ files: [], changes: [], rulesProblem: "gh failed" }, RULES);
  assert.equal(f.level, "high");
  assert.match(f.why, /rules on the base branch could not be read: gh failed/);
});

test("gatherFacts calls a list truncated when GitHub sends fewer files, a bad line or an error", () => {
  const facts = (api) => gatherFacts({ pr: "9", gh: (args) => (args[0] === "api" ? { status: 0, stderr: "", ...api } : { status: 0, stdout: args[1] === "view" ? JSON.stringify({ body: "", headRefOid: HEAD, baseRefName: "main", changedFiles: 2 }) : "[]", stderr: "" }) });
  const line = JSON.stringify({ ...change("docs/a.md"), oldPath: null });
  assert.equal(facts({ stdout: `${line}\n${line}\n` }).truncated, false);
  assert.equal(facts({ stdout: `${line}\n` }).truncated, true);
  assert.equal(facts({ stdout: `${line}\nnot json\n` }).truncated, true);
  assert.equal(facts({ stdout: `${line}\n{}\n` }).truncated, true);
  assert.equal(facts({ stdout: `${line}\n${line}\n`, status: 1 }).truncated, true);
});

test("a head pushed while the script reads makes the list incomplete", () => {
  let views = 0;
  const gh = (args) => {
    if (args[0] === "api") return { status: 0, stdout: JSON.stringify(change("docs/a.md")), stderr: "" };
    if (args[1] === "view") return { status: 0, stdout: JSON.stringify({ body: "", headRefOid: views++ ? BASE : HEAD, baseRefName: "main", changedFiles: 1 }), stderr: "" };
    return { status: 0, stdout: "[]", stderr: "" };
  };
  assert.equal(gatherFacts({ pr: "9", gh }).truncated, true);
});

test("baseRules names a problem for a missing base, a failed read and rules that rate nothing high", () => {
  const read = ({ base = "main", ref = { status: 0, stdout: `${BASE}\n` }, file }) => baseRules({ base, fallback: RISK, gh: (args) => ({ stdout: "", stderr: "", ...(args[1].includes("/git/ref/") ? ref : file) }) });
  assert.equal(read({ file: { status: 0, stdout: RISK } }).problem, "");
  assert.equal(read({ file: { status: 1, stderr: "gh: Not Found (HTTP 404)" } }).problem, "", "a repo without the file takes the fallback");
  assert.match(read({ base: "" }).problem, /no base branch/);
  assert.match(read({ ref: { status: 1 } }).problem, /no commit for base branch/);
  assert.match(read({ file: { status: 1, stderr: "HTTP 502" } }).problem, /could not fetch/);
  for (const text of ["", LAX, "areas:\n  x\n", "pathz:\n  high:\n    - a\n"]) assert.notEqual(read({ file: { status: 0, stdout: text } }).problem, "", JSON.stringify(text));
});

test("loadRules refuses what would silently drop a rule", () => {
  const area = (body) => `areas:\n  a:\n    level: high\n${body}`;
  assert.throws(() => loadRules(area("    paths:\n      - x\n")), /needs a why/);
  assert.throws(() => loadRules(area("    why: w\n    paths:\n")), /empty/);
  assert.throws(() => loadRules(area("    why: w\n    paths:\n      - x\n    lines:\n")), /empty/);
  assert.throws(() => loadRules(area("    why: w\n    path:\n      - x\n")), /unknown key/);
  assert.throws(() => loadRules("tests:\n  deleted: high\n"), /unknown key/);
  assert.throws(() => parseRiskFile("a: 1\na: 2\n"), /twice/);
});

test("decide tells the owner why a high change waits", () => {
  const d = decide({ level: "high", ciState: "passed", verifyOk: true, why: "changes what is deleted" });
  assert.deepEqual(d, { action: "operator", reason: "high risk waits for the operator: changes what is deleted" });
});

/** A gh on PATH for one PR into main: base is risk.yaml on main; every reply comes from a file in dir. */
function fakeGh(dir, { base, changes }) {
  const body = formatRecord({ sha: HEAD, exitCode: 0, output: "ok", command: "prek run" });
  writeFileSync(path.join(dir, "view.json"), JSON.stringify({ body, headRefOid: HEAD, baseRefName: "main", changedFiles: changes.length, additions: 1, deletions: 0 }));
  writeFileSync(path.join(dir, "files.jsonl"), changes.map((c) => JSON.stringify(c)).join("\n"));
  writeFileSync(path.join(dir, "risk.yaml"), base);
  writeFileSync(path.join(dir, "gh"), `#!/bin/sh
case "$*" in
  "pr view"*) cat "${dir}/view.json" ;;
  "pr checks"*) echo '[{"name":"test","bucket":"pass"}]' ;;
  "repo view"*) echo o/r ;;
  *"/files?per_page"*) cat "${dir}/files.jsonl" ;;
  *"/git/ref/heads/main"*) echo ${BASE} ;;
  *"/contents/.harness/risk.yaml?ref=${BASE}"*) cat "${dir}/risk.yaml" ;;
  *"/statuses"*) echo '[{"context":"harness/review","state":"pending","description":"risk high: waits for the operator"}]' ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`);
  chmodSync(path.join(dir, "gh"), 0o755);
}

test("a PR cannot lower its own risk: lax rules in its checkout are ignored for the base branch's", (t) => {
  const dir = tempDir(t, "risk-base-");
  const checkout = path.join(dir, "checkout");
  mkdirSync(path.join(checkout, ".harness"), { recursive: true });
  writeFileSync(path.join(checkout, ".harness/risk.yaml"), LAX);
  spawnSync("git", ["init", "-q"], { cwd: checkout });
  fakeGh(dir, { base: RISK, changes: [change("lib/prune.ts")] });
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: checkout, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  const risk = run("risk", "7");
  assert.equal(risk.status, 0, risk.stderr);
  assert.match(risk.stdout, /^risk high/);
  assert.match(risk.stdout, /- high: changes what is deleted from your worktrees, sessions or stored data \(lib\/prune\.ts\)/);
  const gate = run("gate", "7");
  assert.equal(gate.status, 10, gate.stderr);
  assert.match(gate.stdout, /waits for the operator: changes what is deleted/);
});

test("rules on the base branch that cannot be read rate the PR high", (t) => {
  const dir = tempDir(t, "risk-broken-");
  fakeGh(dir, { base: "areas: [oops", changes: [change("docs/a.md")] });
  const r = spawnSync(process.execPath, [BIN, "risk", "7"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  assert.match(r.stdout, /^risk high/, r.stderr);
  assert.match(r.stdout, /could not be read/);
});
