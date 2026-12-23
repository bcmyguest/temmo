import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { broadcastTopic } from "../../lib/config.ts";
import { addTask, askTask, reviewPacket, taskStoreFile, writeStore } from "../../lib/tasks.ts";
import { phoneFixture } from "../../tools/smoke-ui.mjs";

const HOUR = 3_600_000;
const SURFACES = ["sidebar", "composer", "diff view", "run card", "bell menu", "task board", "phone bar", "session header"];

/**
 * decision-first with every kind of waiting card and task lists that fill several screens: 4 task questions, 8 builds to
 * review (sidebar-width first), one build whose branch moved, and long In progress, Blocked, Backlog and Done groups.
 */
export async function longAgenda(t) {
  const fixture = await phoneFixture({});
  t.after(() => fixture.close());
  const home = dirname(fixture.stateDir), root = join(home, fixture.project), now = Date.now();
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
  const commit = (name, body) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), body); git("add", "-A"); git("commit", "-qm", name); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main");
  const base = commit("notes.md", "# Notes\n");
  const doc = { v: 1, tasks: [] };
  const file = (id, title, status, priority, extra = {}, age = 2 * HOUR) => { addTask(doc, { id, title, status, priority }, now - age); Object.assign(doc.tasks.at(-1), extra); };
  const review = (id, title, priority, moved, age) => {
    git("checkout", "-q", "-b", "builder/" + id, "main");
    const tip = commit(`web/${id}.md`, Array.from({ length: 12 }, (_, line) => `Line ${line + 1} of ${title}`).join("\n") + "\n");
    if (moved) commit(`web/${id}-later.md`, "more\n");
    file(id, title, "review", priority, { owner: fixture.address, review: { ...reviewPacket({ submission: "sub-" + id, commit: tip, base, branch: "builder/" + id,
      criteria: `The ${title.toLowerCase()} keeps its state after a reload.`, check: { code: 0, text: "" }, numstat: git("diff", "--numstat", base, tip) }), at: now - age } });
  };
  review("sidebar-width", "Keep the sidebar width across reloads", "P1", false, 5 * HOUR);
  SURFACES.slice(1).forEach((name, i) => review(name.replace(" ", "-") + "-state", `Restore the ${name} after a reload`, "P2", false, (4 - i / 2) * HOUR));
  review("moved-build", "Rename the count label", "P2", true, 3 * HOUR);
  const asks = [["diff-cache", "Pin the review diff cache to the submitted commit", "Cache the diff by commit or by branch head?", ["By commit", "By branch head"]],
    ["old-sessions", "Drop dead session cards after a day offline", "Hide them, or move them to History?", ["Hide", "Move to History"]],
    ["count-label", "Name the number in the sidebar", "What should the label say?", []],
    ["theme-default", "Follow the system theme on first open", "Ship it in this release?", ["Yes", "Next release"]]];
  asks.forEach(([id, title, text, options], i) => {
    file(id, title, "open", i ? "P2" : "P0", {}, 6 * HOUR);
    askTask(doc, id, { text, options, by: fixture.address }, now - (i + 1) * HOUR / 4);
  });
  SURFACES.forEach((name, i) => file("building-" + i, `Move the ${name} to the shared card`, "building", i % 2 ? "P1" : "P2", { ...(i % 3 ? { owner: fixture.address } : {}),
    progress: [{ at: now - (i + 1) * 60_000, by: fixture.address, text: `Moved the ${name} and its tests; the phone layout is next.` }] }));
  SURFACES.slice(0, 6).forEach((name, i) => file("blocked-" + i, `Remove the old ${name} styles`, "blocked", "P2", { blockers: ["building-" + i] }));
  // In review with nothing to decide: one without a packet, one already accepted.
  file("no-packet", "Write the release note by hand", "review", "P2");
  file("accepted-build", "Shorten the empty states", "review", "P2", { review: { ...doc.tasks[0].review, submission: "sub-accepted", decision: { action: "accept", at: now - HOUR, by: "operator" } } });
  for (let i = 0; i < 24; i++) file("backlog-" + i, `Backlog task ${i + 1}`, i % 3 ? "open" : "decided", i % 4 ? "P2" : "P3");
  for (let i = 0; i < 24; i++) file("done-" + i, `Finished task ${i + 1}`, "done", "P2");
  writeStore(taskStoreFile(fixture.project, { HOME: home, XDG_DATA_HOME: join(home, "data") }), doc);
  fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "approval", from: "claude", session: fixture.address.split("#")[1], harness: "claude",
    id: "5e6f7a8b9c0d", tool: "mcp__temmo__reply_to_operator", summary: "mcp__temmo__reply_to_operator: The layout is ready", expiresAt: now + HOUR }));
  return fixture;
}
