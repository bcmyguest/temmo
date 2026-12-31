import { isTaskId } from "./task-tags.js";
import { SECTION_IDS } from "./settings-sections.js";

// Location hash → console selection: the level, project, session, view tab and subagent run a URL names.
export const LEVELS = [["project", "Project"], ["session", "Sessions"], ["tasks", "Tasks"], ["patterns", "Teams"], ["compactions", "History"]];
// A thread id in the hash (lib/threads.ts THREAD_ID); the thread level is named by it, like home and inbox are by their flags.
const THREAD_ID = /^th_[a-f0-9]{16}$/;
// A native subagent run id (Claude's agentId) whose transcript replaces a session's chat.
const RUN_ID = /^[\w-]{1,128}$/;
// The message a search result opened (docs/phone-ui.md "Search messages"); the chat shows the stored messages around it.
const MESSAGE_ID = /^[\w-]{1,64}$/;
const FOUND_LEVELS = ["project", "session", "thread"];
// Views each level accepts in the hash: a session's chat alone (activity), or beside its subagents, raw activity, diff or PR panel; a thread's chat, or its attempts compared.
export const TABS = { project: [], session: ["activity", "subagents", "raw", "diff", "pr", "tasks"], thread: ["compare", "code", "try"], tasks: [], patterns: [] };

/**
 * The hash (without "#") for a selection; the inverse of parseSelection for the keys it keeps.
 * The patterns level carries the pattern, raw flag, run, the team editor (edit) and the author composer (author).
 */
export function selectionHash(next = {}) {
  if (next.level === "home" || next.level === "inbox" || next.level === "progress") return next.level;
  if (next.level === "pull-requests") return next.project ? `level=pull-requests&project=${encodeURIComponent(next.project)}` : "level=pull-requests";
  if (next.level === "threads") return next.project ? `level=threads&project=${encodeURIComponent(next.project)}` : "level=threads";
  if (next.level === "settings") return next.section ? `level=settings&section=${encodeURIComponent(next.section)}` : "level=settings";
  const params = new URLSearchParams();
  if (next.level === "projects") {
    params.set("level", "projects");
    if (next.current) params.set("current", next.current);
    if (next.from === "chat") params.set("from", "chat");
    return params.toString();
  }
  for (const key of ["project", "level", "harness", "session"]) if (next[key]) params.set(key, next[key]);
  if (next.level === "thread" && THREAD_ID.test(next.thread || "")) params.set("thread", next.thread);
  if ((TABS[next.level || "project"] || []).includes(next.tab)) params.set("tab", next.tab);
  if (next.tab === "subagents" && next.run) params.set("run", next.run);
  if (next.level === "session" && next.session && RUN_ID.test(next.subagent || "")) params.set("subagent", next.subagent);
  if (next.level === "patterns") {
    for (const key of ["pattern", "run"]) if (next[key]) params.set(key, next[key]);
    if (next.raw) params.set("raw", "1");
    if (next.edit) params.set("edit", next.edit);
    if (next.author) params.set("author", "1");
    if (next.edit && next.authorName) params.set("authorName", next.authorName);
  }
  if (next.level === "tasks" && isTaskId(next.task)) params.set("task", next.task);
  if (next.level === "project" && isTaskId(next.composeTask)) params.set("composeTask", next.composeTask);
  if (FOUND_LEVELS.includes(next.level || "project") && MESSAGE_ID.test(next.at || "")) params.set("at", next.at);
  return params.toString();
}

/**
 * The badge counts a project's views show: the tasks not done, the number the sidebar's strip shows too, how many tasks
 * wait on the operator's decision, and the number of patterns and teams.
 */
export function projectViewCounts(data = {}) {
  const tasks = data.tasks?.tasks || [];
  const waiting = tasks.filter(task => task.question && !task.question.answer).length;
  return { tasks: tasks.filter(task => task.status !== "done").length, waiting, patterns: (data.patterns || []).length };
}

/** The selection named by a hash without its "#"; an empty hash, home, or level=home is the Home overview. */
export function parseSelection(hash) {
  const params = new URLSearchParams(hash);
  const level = params.get("level");
  if (!hash || params.has("home") || level === "home") return { project: "", level: "home", harness: "", session: "", tab: "chat", run: "" };
  if (params.has("inbox") || level === "inbox") return { project: "", level: "inbox", harness: "", session: "", tab: "chat", run: "" };
  if (params.has("progress") || level === "progress") return { project: "", level: "progress", harness: "", session: "", tab: "chat", run: "" };
  // The PR list is its own level, reachable from the menu and the phone bar, not only from Home (operator, 2026-12-20).
  if (params.has("prs") || level === "pull-requests") return { project: params.get("project") || "", level: "pull-requests", harness: "", session: "", tab: "chat", run: "" };
  // The phone's Factory page of one project; the sidebar lists no Factory entry.
  if (level === "factory") return { project: params.get("project") || "", level, harness: "", session: "", tab: "chat", run: "" };
  // The Settings page: its groups list, or one group named by section; an unknown section shows the list.
  if (level === "settings") return { project: "", level, harness: "", session: "", tab: "chat", run: "", section: SECTION_IDS.includes(params.get("section")) ? params.get("section") : "" };
  // The phone's thread list of one project, or of every project with none named, and its Projects page; current is the project it checks and from=chat gives it a Back arrow.
  if (level === "threads") return { project: params.get("project") || "", level, harness: "", session: "", tab: "chat", run: "" };
  if (level === "projects") {
    const current = params.get("current");
    return { project: "", level, harness: "", session: "", tab: "chat", run: "", ...(current ? { current } : {}), ...(params.get("from") === "chat" ? { from: "chat" } : {}) };
  }
  const found = MESSAGE_ID.test(params.get("at") || "") ? { at: params.get("at") } : {};
  // The thread level names one thread of a project (docs/threads.md "Thread view"); without a valid id the hash falls through to the project chat.
  if (level === "thread" && THREAD_ID.test(params.get("thread") || "")) {
    return { project: params.get("project") || "", level: "thread", harness: "", session: "", tab: TABS.thread.includes(params.get("tab")) ? params.get("tab") : "chat", run: "", thread: params.get("thread"), ...found };
  }
  const tab = params.get("tab");
  // An old link to the board (level=project&tab=tasks) opens the Tasks level.
  const named = level === "project" && tab === "tasks" ? "tasks" : level;
  const at = LEVELS.some(([id]) => id === named) ? named : "project";
  // Old links with tab=chat or tab=activity open a session's timeline.
  const sessionTab = TABS.session.includes(tab) ? tab : "activity";
  const base = {
    project: params.get("project") || "",
    level: at,
    harness: params.get("harness") || "",
    session: params.get("session") || "",
    tab: at === "session" ? sessionTab : "chat",
    run: at === "session" && tab === "subagents" ? params.get("run") || "" : "",
  };
  if (FOUND_LEVELS.includes(at)) Object.assign(base, found);
  // pattern names the one inspected, raw=1 shows its definition text; edit=1 opens its team editor, edit=new a new team;
  // author=1 opens the describe-a-team composer; authorName carries the name typed there into a new editor; run names a run.
  if (at === "patterns") {
    const edit = params.get("edit") || "";
    return {
      ...base, pattern: params.get("pattern") || "", raw: params.get("raw") === "1", ...(edit ? { edit } : {}),
      ...(params.get("author") === "1" ? { author: true } : {}), ...(edit && params.get("authorName") ? { authorName: params.get("authorName") } : {}),
      run: params.get("run") || "",
    };
  }
  if (at === "tasks" && isTaskId(params.get("task"))) return { ...base, task: params.get("task") };
  if (at === "project" && isTaskId(params.get("composeTask"))) return { ...base, composeTask: params.get("composeTask") };
  // from/to (epoch ms) cut a session's timeline to one schedule run; no other session tab reads them.
  const window = at === "session" && base.tab === "activity" ? timeWindow(params) : null;
  // subagent names a native run of the session whose transcript the chat pane shows (docs/phone-ui.md "Subagents").
  const subagent = at === "session" && base.session && RUN_ID.test(params.get("subagent") || "") ? params.get("subagent") : "";
  return { ...base, ...(window ? { window } : {}), ...(subagent ? { subagent } : {}) };
}

// The {from, to} range a hash names, or null when a bound is missing, out of order or not a positive epoch time.
function timeWindow(params) {
  const from = Number(params.get("from"));
  const to = Number(params.get("to"));
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from > 0 && to >= from ? { from, to } : null;
}
