// .worktreeinclude: a gitignore-syntax list at the repo root of the gitignored files a new worktree or builder sandbox
// starts with (the convention Claude Code, Codex and Conductor read). Tracked files come from the checkout, not from here.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export const INCLUDE_FILE = ".worktreeinclude";

function listGit(root: string, args: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  return new Promise((done, fail) => {
    execFile("git", ["-C", root, ...args], { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return fail(new Error(`git ${args[0]} failed: ${(stderr || error.message).trim().split("\n")[0]}`));
      done(stdout.split("\0").filter(Boolean));
    });
  });
}

/** The gitignored, untracked files under root that .worktreeinclude matches, relative to root; [] without the file. */
export async function includedFiles(root: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  if (!existsSync(join(root, INCLUDE_FILE))) return [];
  const ignored = new Set(await listGit(root, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], env));
  const matched = await listGit(root, ["ls-files", "--others", "--ignored", `--exclude-from=${INCLUDE_FILE}`, "-z"], env);
  return matched.filter((file) => ignored.has(file));
}

/**
 * Copies the included files from the repo root into a new worktree, before its setup runs. A file the worktree already
 * has is left alone. Returns the paths copied, relative to the worktree.
 */
export async function copyIncludedFiles(root: string, worktree: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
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
