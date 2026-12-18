// .worktreeinclude: the gitignored files a project lists (gitignore syntax) that a new worktree or builder sandbox also gets,
// as Claude Code, Codex and Conductor read the same file. git decides what is ignored and what a pattern matches, so a
// tracked file is never in the list and a file git does not ignore is left to git.
import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export const INCLUDE_FILE = ".worktreeinclude";
const LIST_MAX_BYTES = 256 * 1024 * 1024;

function gitList(root: string, args: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", root, ...args], { maxBuffer: LIST_MAX_BYTES }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed: ${String(stderr).trim() || error.message}`));
      else resolve(String(stdout).split("\0").filter(Boolean));
    });
  });
}

/** The gitignored, untracked files under root that .worktreeinclude matches, relative to root and sorted; [] without the file. */
export async function includedFiles(root: string): Promise<string[]> {
  const file = join(root, INCLUDE_FILE);
  if (!existsSync(file)) return [];
  const ignored = new Set(await gitList(root, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"]));
  // With --ignored, --exclude-from lists the untracked files its patterns match, whether or not .gitignore hides them.
  const matched = await gitList(root, ["ls-files", "--others", "--ignored", `--exclude-from=${file}`, "-z"]);
  return matched.filter((rel) => ignored.has(rel)).sort();
}

/**
 * Copies the included files from root into a fresh worktree, keeping their permission bits, before the worktree's setup
 * runs. A file already there is kept as it is. Returns the paths copied; a repo with no .worktreeinclude copies nothing.
 */
export async function copyIncludedFiles(root: string, worktree: string): Promise<string[]> {
  const copied: string[] = [];
  for (const rel of await includedFiles(root)) {
    const dest = join(worktree, rel);
    if (existsSync(dest)) continue;
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(root, rel), dest);
    chmodSync(dest, statSync(join(root, rel)).mode & 0o777);
    copied.push(rel);
  }
  return copied;
}
