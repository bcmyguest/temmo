/** Thread naming (docs/threads.md "Naming"): what a session or a start calls its thread, and when a title may change. */
import path from "node:path";
import { TEXT_MAX, clean, promptPurpose } from "./thread-purpose.ts";

export const UNTITLED = "Untitled";
// A worktree or subagent label repeats the address and names nothing.
const MACHINE_NAME = /^agent-[0-9a-f]{8,}$/i;

export { TEXT_MAX, clean };

export type TitleInput = { purpose?: unknown; activity?: unknown; prompt?: unknown; name?: unknown };

/** The title a lead session gives its thread: its purpose, else its set_identity activity line, else its first prompt's first meaningful line. */
export function sessionTitle({ purpose, activity, prompt }: TitleInput): string {
  const line = (value: unknown) => String(value ?? "").split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) || "";
  return clean(line(purpose)) || clean(line(activity)) || promptPurpose(prompt);
}

/** A title when the session has given none: its name, else the worktree folder; never the session address. */
export function fallbackTitle(s: TitleInput, worktree: string, base: string): string {
  const name = typeof s.name === "string" ? clean(s.name) : "";
  if (name && !name.includes("#") && !MACHINE_NAME.test(name)) return name;
  return worktree && worktree !== base ? path.basename(worktree) : UNTITLED;
}

// The names the sync gave before sessions named their threads: an address, or the worktree folder.
const placeholder = (title: string, worktree: string) => title.includes("#") || Boolean(worktree && title === path.basename(worktree));
// A pattern run's thread before its session names it.
const RUN_TITLE = /^run \S+$/;
const flat = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();

/**
 * The thread's next title from its lead session, or null to keep it: an operator rename keeps it; a row from before
 * title_source changes only while its title is a placeholder; an auto title follows the activity line, and takes a prompt
 * title only over a fallback or a title cut from that same prompt, so a later prompt never replaces the first.
 */
export function nextTitle(thread: { title: string; titleSource?: string | null; worktree?: string; purpose?: string }, lead: TitleInput, base = ""): string | null {
  if (thread.titleSource === "operator") return null;
  const worktree = thread.worktree || "";
  const own = sessionTitle(lead);
  const stale = placeholder(thread.title, worktree);
  if (thread.titleSource !== "auto" && !stale) return null;
  // What the thread is for outlasts what its lead does at the moment.
  const purpose = clean(thread.purpose) || clean(lead.purpose);
  if (purpose) return purpose !== thread.title ? purpose : null;
  const fallback = fallbackTitle(lead, worktree, base);
  const filler = stale || thread.title === fallback || thread.title === UNTITLED || RUN_TITLE.test(thread.title);
  const activity = sessionTitle({ activity: lead.activity });
  const fromPrompt = Boolean(thread.title) && flat(lead.prompt).startsWith(flat(thread.title));
  const next = activity || (own && (filler || fromPrompt) ? own : stale ? fallback : thread.title);
  return next !== thread.title ? next : null;
}

/** The session a thread is named after: its lead, else its first member. */
export const leadOf = (thread: { leadSession?: string | null; sessions?: string[] }): string => thread.leadSession || thread.sessions?.[0] || "";
