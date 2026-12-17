// Only lib/pr-head.ts may push to a PR head in lib/: any other file that passes "push" as a git argument pushes
// without recording the verify (docs/harness2-v2.md step 2). A text scan, so it reads the sources as written.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = "lib/pr-head.ts";
// A git argv that starts with "push": ["push", "origin", ...] or ["push", "--quiet", ...]. Other "push" strings
// (a delivery action, Array.prototype.push) do not match.
const GIT_PUSH_ARGV = /\[\s*"push"\s*,/;

function tsFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsFiles(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

/** The lines in sources (path -> text) that pass "push" as a git argument, as path:line. */
export function rawPushes(sources) {
  return Object.entries(sources).flatMap(([file, text]) =>
    text.split("\n").flatMap((line, i) => (GIT_PUSH_ARGV.test(line) ? [`${file}:${i + 1}`] : [])));
}

test("lib/ pushes only through lib/pr-head.ts", () => {
  const sources = {};
  for (const path of tsFiles(join(ROOT, "lib"))) {
    const file = relative(ROOT, path);
    if (file !== HELPER) sources[file] = readFileSync(path, "utf8");
  }
  assert.deepEqual(rawPushes(sources), [], "push to a PR head through lib/pr-head.ts (pushPrHead or pushBranch)");
});

test("the scan flags a git push argv and ignores other uses of the word", () => {
  const hits = rawPushes({
    "lib/a.ts": 'await run("git", ["push", "origin", "HEAD:refs/heads/team/x"]);\n',
    "lib/b.ts": 'type Action = "push" | "wait";\nlist.push(item);\nreturn ready ? "push" : "wait";\n',
  });
  assert.deepEqual(hits, ["lib/a.ts:1"]);
});
