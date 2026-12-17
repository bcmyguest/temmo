// Only lib/pr-head.ts may push to a PR head in lib/. A push is any "push" word that reaches git: a literal argv, a
// multiline one, or one built in a variable. The check reads the TypeScript syntax tree, so line breaks and layout do
// not hide it. A git call whose argv is neither a literal nor a parameter of its function (a pass-through wrapper, whose
// callers are scanned) cannot be checked, so it fails too.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = "lib/pr-head.ts";
// "push" here is not a git argument: lib/delivery.ts names a delivery action with it.
const NOT_GIT = new Set(["lib/delivery.ts"]);
// Calls that run a process: the first argument names the program.
const RUNNERS = new Set(["run", "execRun", "execFile", "execFileSync", "spawn", "spawnSync"]);

function tsFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsFiles(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

const isString = (node, text) => ts.isStringLiteral(node) && node.text === text;

function enclosingFunction(node) {
  for (let p = node.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return p;
  return undefined;
}

// Whether name is a parameter of the function around node (a rest parameter too).
function isParameterOf(node, name) {
  const fn = enclosingFunction(node);
  return Boolean(fn?.parameters.some((param) => ts.isIdentifier(param.name) && param.name.text === name));
}

/** The places in sources (path -> text) where a push may reach git, as path:line. */
export function rawPushes(sources) {
  const hits = [];
  for (const [file, text] of Object.entries(sources)) {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const at = (node) => `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
    const visit = (node) => {
      if (!NOT_GIT.has(file) && isString(node, "push") && !ts.isLiteralTypeNode(node.parent)) hits.push(at(node));
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && RUNNERS.has(node.expression.text)
        && node.arguments.length > 1 && isString(node.arguments[0], "git")) {
        const argv = node.arguments[1];
        const literal = ts.isArrayLiteralExpression(argv);
        const passed = ts.isIdentifier(argv) && isParameterOf(node, argv.text);
        if (!literal && !passed) hits.push(`${at(node)} (git argv is not a literal)`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
}

test("lib/ pushes only through lib/pr-head.ts", () => {
  const sources = {};
  for (const path of tsFiles(join(ROOT, "lib"))) {
    const file = relative(ROOT, path);
    if (file !== HELPER) sources[file] = readFileSync(path, "utf8");
  }
  assert.deepEqual(rawPushes(sources), [], "push to a PR head through lib/pr-head.ts (pushPrHead or pushBranch)");
});

test("the scan flags a literal, multiline, or variable push, and an unchecked git argv", () => {
  const hits = rawPushes({
    "lib/a.ts": 'await run("git", ["push", "origin", "x"]);\n',
    "lib/b.ts": 'await run("git", [\n  "origin-less",\n  "push",\n]);\n',
    "lib/c.ts": 'const args = ["push", "origin"];\nawait run("git", args);\n',
    "lib/d.ts": "const argv = pickArgs();\nawait run(\"git\", argv);\n",
  });
  assert.deepEqual(hits, ["lib/a.ts:1", "lib/b.ts:3", "lib/c.ts:1", "lib/c.ts:2 (git argv is not a literal)", "lib/d.ts:2 (git argv is not a literal)"]);
});

test("a pass-through wrapper is not a finding, and a non-git push word elsewhere in an allowed file is not one", () => {
  assert.deepEqual(rawPushes({
    "lib/wrap.ts": "export async function git(run, argv) {\n  return run(\"git\", argv);\n}\n",
    "lib/delivery.ts": 'export const pick = (ready) => (ready ? "push" : "wait");\n',
    "lib/find.ts": 'const gitFile = findExecutable("git", path);\n',
  }), []);
});
