import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { mergePr } from "../lib/land.ts";

// F1 of docs/code-landing.md: every landing path merges with --rebase, one merge method.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHA = "a".repeat(40);
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const CHECK = { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" };
const LOW = JSON.stringify({ pr: 7, sha: SHA, level: "low", action: "merge", reason: "ok" });

function fakeRun() {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push({ file, argv, options });
    if (file === "gh" && argv[1] === "view") return ok(JSON.stringify({ state: "OPEN", headRefOid: SHA, statusCheckRollup: [CHECK] }));
    if (file === "gh" && argv[1] === "merge") return ok();
    if (argv.includes("gate")) return ok(LOW);
    throw new Error("unexpected call " + file + " " + argv.join(" "));
  };
  run.calls = calls;
  return run;
}

test("mergePr merges with --rebase --match-head-commit, not a merge commit", async () => {
  const run = fakeRun();
  assert.deepEqual(await mergePr(7, SHA, { run, cwd: "/host" }), { merged: true, number: 7 });
  const merges = run.calls.filter((c) => c.file === "gh" && c.argv[1] === "merge");
  assert.deepEqual(merges.map((c) => c.argv), [["pr", "merge", "7", "--rebase", "--match-head-commit", SHA]]);
});

// rg -- "--merge\b" finds no merge call in the three landing paths; each one names --rebase.
for (const file of ["lib/land.ts", "lib/merge-sweep.ts", "lib/forge.ts"]) {
  test(`${file} merges only with --rebase`, () => {
    const text = readFileSync(path.join(ROOT, file), "utf8");
    assert.doesNotMatch(text, /"--merge"|--merge\b/, `${file} still has a merge-commit call`);
    assert.match(text, /"--rebase"/, `${file} has no --rebase merge`);
  });
}
