// Turns a smoke-fixture thread's worktree into a real git worktree with a commit, an uncommitted edit and a new file, so
// the session panel's Diff tab has something to show (tools/shots.mjs, test/session-diff-refresh-browser.test.mjs).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const SIDEBAR_CSS = ".sidebar {\n  width: 18rem;\n  border-radius: 8px;\n}\n";

/** env: the git environment (a test passes its hermetic one); returns a writer for files in the worktree. */
export function diffWorktree(thread, env = process.env) {
  const tree = thread.worktree;
  const root = tree.split("/.claude/")[0];
  const gitEnv = { GIT_AUTHOR_NAME: "temmo", GIT_AUTHOR_EMAIL: "temmo@example.invalid", GIT_COMMITTER_NAME: "temmo", GIT_COMMITTER_EMAIL: "temmo@example.invalid", ...env };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: gitEnv, stdio: "pipe" });
  writeFileSync(join(root, ".gitignore"), ".claude/\n");
  writeFileSync(join(root, "sidebar.css"), ".sidebar {\n  width: 16rem;\n  border-radius: 6px;\n}\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  git(root, "worktree", "add", "-q", "-b", thread.branch, tree);
  writeFileSync(join(tree, "sidebar.css"), SIDEBAR_CSS);
  git(tree, "commit", "-q", "-am", "Widen the sidebar");
  writeFileSync(join(tree, "rail.css"), ".rail {\n  display: grid;\n}\n");
  return (name, text) => writeFileSync(join(tree, name), text);
}
