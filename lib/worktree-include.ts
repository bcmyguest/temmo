// .worktreeinclude: the gitignored files a repo lists (gitignore syntax, the same file Claude Code, Codex and Conductor read),
// copied into each new thread worktree and builder sandbox. Tracked files are never copied: git already has them.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export const INCLUDE_FILE = ".worktreeinclude";

/**
 * The repo-relative files that .worktreeinclude matches and that are gitignored and untracked, sorted. A repo with no
 * .worktreeinclude has none. Git does the matching: `ls-files -o -i` lists untracked files a pattern set ignores, so the
 * intersection of the include file's patterns with the .gitignore ones is what the include file asks for.
 */
export async function includedFiles(root: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const file = join(root, INCLUDE_FILE);
  if (!existsSync(file)) return [];
  const [matched, ignored] = await Promise.all([
    gitList(root, ["ls-files", "-o", "-i", "-z", `--exclude-from=${file}`], env),
    gitList(root, ["ls-files", "-o", "-i", "-z", "--exclude-standard"], env),
  ]);
  const ignoredSet = new Set(ignored);
  return matched.filter((rel) => ignoredSet.has(rel)).sort();
}

/**
 * Copies each included file into a new worktree, before its setup runs, and returns the paths copied. A file the worktree
 * already has is left alone. Only the names reach the caller's log: the contents are never read into a string.
 */
export async function copyWorktreeInclude(root: string, worktree: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const copied: string[] = [];
  for (const rel of await includedFiles(root, env)) {
    const to = join(worktree, rel);
    if (existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(root, rel), to);
    copied.push(rel);
  }
  return copied;
}

function gitList(root: string, args: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", root, ...args], { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed in ${root}: ${String(stderr).trim() || error.message}`));
      else resolve(stdout.split("\0").filter(Boolean));
    });
  });
}
