"use client";
// "Tell me when this finishes": the watch state from the server, the thread menu entry, and the open thread's button.
import { useEffect, useReducer } from "react";
import { Bell, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { MenuItem } from "@ui-sdk/react/menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ensurePush } from "@/lib/push-enable";
import { verdictOf } from "@/lib/thread-watch-rules";
import type { Agent, Thread } from "@/lib/thread-groups";
import { ITEM } from "./menu-classes";

const REFRESH_MS = 15_000;
const REFUSED = { denied: "Notifications are blocked for this site, so this cannot tell you.", default: "Turn on notifications to get this." };
// One toast for the watch, so a refusal or a second tap replaces the line before it.
const TOAST = { id: "thread-watch" };
// The watched thread ids per project, as the server last said.
const known = new Map<string, Set<string>>();
const subscribers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function emit() { for (const notify of subscribers) notify(); }

async function fetchWatches(project: string) {
  const res = await fetch("/api/thread-watch?project=" + encodeURIComponent(project));
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Request failed");
  known.set(project, new Set(body.threads || []));
  emit();
}

// Watches clear on the server when a thread settles, so the page re-reads the projects it holds watches for.
function refresh() {
  for (const [project, threads] of known) if (threads.size) fetchWatches(project).catch(() => {});
}

/** The project's watched thread ids, or undefined until the first read. */
export function useWatched(project: string): Set<string> | undefined {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    subscribers.add(rerender);
    if (!known.has(project)) fetchWatches(project).catch(() => {});
    timer ??= setInterval(refresh, REFRESH_MS);
    return () => {
      subscribers.delete(rerender);
      if (!subscribers.size) { clearInterval(timer); timer = undefined; }
    };
  }, [project]);
  return known.get(project);
}

/** Asks for or cancels a watch. Asking first gets push permission; a refusal throws its line and stores nothing. */
export async function setWatch(project: string, thread: string, on: boolean) {
  if (on) {
    const permission = await ensurePush();
    if (permission !== "granted") throw new Error(permission === "denied" ? REFUSED.denied : REFUSED.default);
  }
  const res = await fetch("/api/thread-watch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project, thread, watch: on }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Request failed");
  const threads = new Set(known.get(project));
  if (body.watching) threads.add(thread); else threads.delete(thread);
  known.set(project, threads);
  emit();
}

function toggle(project: string, thread: string, on: boolean) {
  setWatch(project, thread, on).then(() => { if (on) toast.success("You'll get a notification when this finishes", TOAST); else toast.dismiss(TOAST.id); },
    err => toast.error(err.message, TOAST));
}

const working = (agents: Agent[], now: number) => agents.length > 0 && !verdictOf(agents, now);

/** The thread menu entry: offered while the thread still works, and always while it is watched. */
export function WatchMenuItem({ project, thread, agents, now }: { project: string; thread: string; agents: Agent[]; now: number }) {
  const on = useWatched(project)?.has(thread) ?? false;
  if (!on && !working(agents, now)) return null;
  return <MenuItem className={ITEM} onSelect={() => toggle(project, thread, !on)}>{on ? "Stop waiting for this" : "Tell me when this finishes"}</MenuItem>;
}

/** The open thread's button on the composer's destination line, shown while the thread works or is watched; on a phone a draft leaves only its bell. */
export function WatchButton({ project, thread, agents, now }: { project: string; thread: Thread; agents: Agent[]; now: number }) {
  const on = useWatched(project)?.has(thread.id) ?? false;
  if (!on && !working(agents.filter(agent => !agent.gone && thread.sessions?.includes(agent.id)), now)) return null;
  // The 44 px height reaches over the line's padding; keeping the focus where it is leaves a phone's keyboard as it was.
  return <button type="button" data-watch aria-label="Tell me when this finishes" aria-pressed={on} title={on ? "Stop waiting for this" : "Tell me when this finishes"}
    onMouseDown={event => event.preventDefault()} onClick={event => { event.stopPropagation(); toggle(project, thread.id, !on); }}
    className={cn("-mb-2 -mr-3 -mt-5 ml-auto flex h-11 min-w-11 shrink-0 cursor-pointer items-baseline justify-end gap-1 rounded-md pb-2 pl-2 pr-3 pt-5 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:self-center",
      on ? "text-primary [&_svg]:fill-current" : "text-muted-foreground hover:text-foreground")}>
    <Bell aria-hidden/><span className="max-md:group-data-drafting/line:-ml-1 max-md:group-data-drafting/line:w-0 max-md:group-data-drafting/line:overflow-hidden whitespace-nowrap">Tell me when done</span></button>;
}

/** The header's Add agent button for a session or thread. */
export function ThreadHeaderTools({ level, thread, paused, disabled, addAgent }: { level: string; paused: boolean; thread: Thread; disabled: boolean; addAgent: () => void }) {
  if (paused) return null;
  return <Button variant="ghost" size="icon" className={cn("max-md:hidden", level === "session" && "@max-[35rem]:hidden")} aria-label={"Add agent to " + (thread.title || "this thread")}
    title="Add agent to this thread" disabled={disabled} onClick={addAgent}><UserPlus/></Button>;
}
