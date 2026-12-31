// What an attempt changed, read from git: its commit against the commit every attempt started from (docs/threads.md
// "Compare attempts"). Nothing here comes from what an agent said.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AttemptWork, WorkFile } from "../web/lib/compare.ts";
import { DIFF_MAX_LINES } from "../web/lib/tool-diff.js";
import { parseDiff, type DiffEntry } from "./diff-files.ts";
import { hostSaved } from "./saved-work.ts";
import { PLAIN_DIFF, untrackedDiff } from "./sessions/git-refs.ts";

const GIT_MS = 10_000;
const DIFF_MAX_BYTES = 16 * 1024 * 1024;
const UNTRACKED = { fileBytes: 512 * 1024, totalBytes: 4 * 1024 * 1024 };
const SHA = /^[0-9a-f]{40,64}$/;
const TEST_FILE = /(^|\/)(tests?|__tests__|specs?)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|(^|\/)conftest\.py$|_test\.(go|py|rb)$|Tests?\.(java|kt|cs)$/;
// One line that declares a test, in the common runners of JavaScript, Python, Go, Rust, Ruby and the JVM.
const TEST_LINE = /^\s*(?:(?:test|it)(?:\.(?:only|each))?\s*\(|(?:async\s+)?def test_\w*\s*\(|func Test\w*\s*\(|#\[(?:\w+::)*test\b|@Test\b|(?:it|test) ["'])/;
// Files that decide what a project's checks do.
const CHECK_CONFIG = /(^|\/)(package\.json|tsconfig[^/]*\.json|pyproject\.toml|tox\.ini|pytest\.ini|setup\.cfg|Makefile|justfile|noxfile\.py|\.pre-commit-config\.yaml|\.?(eslint|oxlint|prettier|biome|jest|vitest|playwright|babel|ruff|mypy)[^/]*\.(json|jsonc|js|cjs|mjs|ts|toml|ini|ya?ml)|\.(eslint|oxlint|prettier|babel)rc)$/;

export type WorkSource = { root: string; cwd: string; label: string; branch: string; host: boolean; env: NodeJS.ProcessEnv };

export const isTestFile = (path: string): boolean => TEST_FILE.test(path);

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((done, fail) => {
    execFile("git", ["-C", cwd, ...args], { env, timeout: GIT_MS, maxBuffer: DIFF_MAX_BYTES, encoding: "utf8" }, (error, stdout, stderr) => {
      if (!error) return done(stdout);
      const tooBig = (error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      fail(new Error(tooBig ? "Its change is too large to show here" : `git ${args[0]} failed: ${stderr.trim().split("\n").at(-1) || error.message}`));
    });
  });
}

/** The commit an attempt's work is at: its saved work, its worktree, else its branch once the worktree is gone. */
export async function attemptCommit({ root, cwd, label, branch, env }: Omit<WorkSource, "host">): Promise<string> {
  const saved = await hostSaved({ root, cwd, label, env });
  const sha = saved?.sha ?? (await git(root, ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`], env).catch(() => "")).trim();
  if (!SHA.test(sha)) throw new Error("Its work is no longer on this machine");
  return sha;
}

// Tests declared by the added lines minus those the removed lines declared, so a moved or edited test counts as none.
function newTests(files: DiffEntry[]): number {
  let count = 0;
  for (const file of files) {
    if (!isTestFile(file.path) && !file.path.endsWith(".rs")) continue;
    const lines = (file.patch ?? "").split("\n");
    for (const line of lines.slice(lines.findIndex((text) => text.startsWith("@@")) + 1)) {
      if (TEST_LINE.test(line.slice(1))) count += line.startsWith("+") ? 1 : line.startsWith("-") ? -1 : 0;
    }
  }
  return Math.max(0, count);
}

/** Sizes, changed files and new tests of one diff; a file over the page's line limit loses its patch, never its size. */
export function sizeOf(text: string): Pick<AttemptWork, "files" | "added" | "removed" | "newTests" | "testFiles" | "checkFiles"> {
  const files = parseDiff(text);
  const sum = (key: "added" | "removed") => files.reduce((total, file) => total + file[key], 0);
  return {
    files: files.map(({ patch, ...file }): WorkFile => (file.added + file.removed > DIFF_MAX_LINES ? { ...file, folded: true } : { ...file, patch })),
    added: sum("added"), removed: sum("removed"), newTests: newTests(files),
    testFiles: files.filter((file) => isTestFile(file.path)).length,
    checkFiles: files.filter((file) => CHECK_CONFIG.test(file.path)).map((file) => file.path),
  };
}

/** One attempt's change against base. A host session's uncommitted edits are read from its worktree; a sandbox's are in its saved commit. `known` answers a diff read before. */
export async function attemptWork(base: string, source: WorkSource, known: (commit: string) => string | undefined = () => undefined): Promise<{ commit: string; diff: string }> {
  if (!SHA.test(base)) throw new Error("The comparison names no starting commit");
  const commit = await attemptCommit(source);
  const { root, cwd, env } = source;
  if (!source.host || !existsSync(join(cwd, ".git"))) return { commit, diff: known(commit) ?? await git(root, ["diff", "--find-renames", ...PLAIN_DIFF, base, commit, "--"], env) };
  const tracked = await git(cwd, ["diff", "--find-renames", ...PLAIN_DIFF, base, "--"], env);
  return { commit, diff: tracked + await untrackedDiff("git", cwd, env, UNTRACKED) };
}
