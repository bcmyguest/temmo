"use client";
// "Tell me when this finishes": the watch state from the server, the thread menu entry, and the header toggle.
import { useEffect, useReducer } from "react";
import { Bell, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { MenuItem } from "@ui-sdk/react/menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ensurePush } from "@/lib/push-enable";
import { verdictOf } from "@/lib/thread-watch-rules";
import type { Agent } from "@/lib/thread-groups";
import { ITEM } from "./menu-classes";

const REFRESH_MS = 15_000;
const REFUSED = { denied: "Notifications are blocked for this site, so this cannot tell you.", default: "Turn on notifications to get this." };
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
  setWatch(project, thread, on).catch(err => toast.error(err.message));
}

/** The thread menu entry: offered while the thread still works, and always while it is watched. */
export function WatchMenuItem({ project, thread, agents, now }: { project: string; thread: string; agents: Agent[]; now: number }) {
  const on = useWatched(project)?.has(thread) ?? false;
  if (!on && (!agents.length || verdictOf(agents, now))) return null;
  return <MenuItem className={ITEM} onSelect={() => toggle(project, thread, !on)}>{on ? "Stop waiting for this" : "Tell me when this finishes"}</MenuItem>;
}

/** The header's bell while the thread is watched; pressing it stops the watch. */
export function WatchBell({ project, thread }: { project: string; thread: string }) {
  const on = useWatched(project)?.has(thread) ?? false;
  if (!on) return null;
  return <Button variant="ghost" size="icon" className="max-md:size-11 max-md:[&_svg]:size-5" aria-label="Tell me when this finishes" aria-pressed="true" title="Stop waiting for this"
    onClick={() => toggle(project, thread, false)}><Bell aria-hidden/></Button>;
}

/** The header's right-side tools for a session or thread: the watch bell, then Add agent to the thread. */
export function ThreadHeaderTools({ level, project, thread, paused, disabled, addAgent }: { level: string; paused: boolean; project: string; thread: { id: string; title?: string }; disabled: boolean; addAgent: () => void }) {
  return <>
    <WatchBell project={project} thread={thread.id}/>
    {!paused && <Button variant="ghost" size="icon" className={cn("max-md:hidden", level === "session" && "@max-[35rem]:hidden")} aria-label={"Add agent to " + (thread.title || "this thread")}
      title="Add agent to this thread" disabled={disabled} onClick={addAgent}><UserPlus/></Button>}
  </>;
}
