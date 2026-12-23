import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addTask, reviewPacket } from "../../lib/tasks.ts";

/** A git repo at root with one build, and a task store holding a review of it that can be decided and one whose branch has moved. */
export function reviewFixture(root) {
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  const commit = (name, body) => { writeFileSync(join(root, name), body); git("add", "-A"); git("commit", "-qm", name); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main");
  const base = commit("notes.md", "# Notes\n");
  git("checkout", "-q", "-b", "builder/moved");
  const left = commit("moved.md", "one\n");
  commit("moved.md", "two\n");
  git("checkout", "-q", "-b", "builder/current", "main");
  const tip = commit("width.md", "The sidebar remembers its width.\n");
  const packet = (submission, sha, branch) => reviewPacket({ submission, commit: sha, base, branch, criteria: "The sidebar opens at the width it had.",
    check: { code: 0, text: "" }, numstat: git("diff", "--numstat", base, sha) });
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "sidebar-width", title: "Keep the sidebar width across reloads", priority: "P1" }, 1000);
  addTask(doc, { id: "moved-build", title: "Rename the count label", priority: "P2" }, 1000);
  Object.assign(doc.tasks[0], { status: "review", review: packet("sub-current", tip, "builder/current") });
  Object.assign(doc.tasks[1], { status: "review", review: packet("sub-moved", left, "builder/moved") });
  return doc;
}
