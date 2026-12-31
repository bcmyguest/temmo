// Finds a repo's git files without starting git.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

/** The --local git config file git reads from root, or "" when no .git sits at or above it. */
export function gitConfigFile(root: string): string {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, ".git");
    try {
      if (statSync(dotGit).isDirectory()) return path.join(dotGit, "config");
      const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
      if (!gitdir) return "";
      const own = path.resolve(dir, gitdir);
      let common = own;
      try { common = path.resolve(own, readFileSync(path.join(own, "commondir"), "utf8").trim()); } catch { /* not a linked worktree */ }
      return path.join(common, "config");
    } catch { /* not here */ }
    if (path.dirname(dir) === dir) return "";
  }
}
