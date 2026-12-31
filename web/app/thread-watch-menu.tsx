"use client";
// "Tell me when this finishes": the watch state from the server, the thread menu entry, and the open thread's button.
import { useEffect, useReducer } from "react";
import { Bell, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { MenuItem } from "@ui-sdk/react/menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ensurePush } from "@/lib/push-enable";
import { createWatches } from "@/lib/thread-watch-state";
import { verdictOf } from "@/lib/thread-watch-rules";
import type { Agent, Thread } from "@/lib/thread-groups";
import { ITEM } from "./menu-classes";

const REFRESH_MS = 15_000;
const REFUSED = { denied: "Notifications are blocked for this site, so this cannot tell you.", default: "Turn on notifications to get this." };
// One toast for the watch, so a refusal or a second tap replaces the line before it.
const TOAST = { id: "thread-watch" };
// How many entries and buttons are on the page; the timer runs while there is one.
let shown = 0;
let timer: ReturnType<typeof setInterval> | undefined;

async function ask(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Request failed");
  return body;
}

const watches = createWatches({
  read: async project => (await ask("/api/thread-watch?project=" + encodeURIComponent(project))).threads || [],
  save: async (project, thread, watch) => Boolean((await ask("/api/thread-watch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project, thread, watch }) })).watching),
  push: async () => {
    const permission = await ensurePush();
    if (permission !== "granted") throw new Error(permission === "denied" ? REFUSED.denied : REFUSED.default);
  },
});

// Watches clear on the server when a thread settles, so the page re-reads the projects it holds watches for.
function refresh() {
  for (const project of watches.watching()) watches.load(project).catch(() => {});
}

/** Whether the thread is watched, a tap still being saved included; false until the first read. */
function useWatched(project: string, thread: string): boolean {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const leave = watches.subscribe(rerender);
    shown++;
    if (!watches.loaded(project)) watches.load(project).catch(() => {});
    timer ??= setInterval(refresh, REFRESH_MS);
    return () => {
      leave();
      if (!--shown) { clearInterval(timer); timer = undefined; }
    };
  }, [project]);
  return watches.has(project, thread);
}

function toggle(project: string, thread: string, on: boolean) {
  watches.set(project, thread, on).then(saved => {
    if (!saved) return;
    if (on) toast.success("You'll get a notification when this finishes", TOAST); else toast.dismiss(TOAST.id);
  }, err => toast.error(err.message, TOAST));
}

const working = (agents: Agent[], now: number) => agents.length > 0 && !verdictOf(agents, now);

/** The thread menu entry: offered while the thread still works, and always while it is watched. */
export function WatchMenuItem({ project, thread, agents, now }: { project: string; thread: string; agents: Agent[]; now: number }) {
  const on = useWatched(project, thread);
  if (!on && !working(agents, now)) return null;
  return <MenuItem className={ITEM} onSelect={() => toggle(project, thread, !on)}>{on ? "Stop waiting for this" : "Tell me when this finishes"}</MenuItem>;
}

/** The open thread's button on the composer's destination line, shown while the thread works or is watched; on a phone a draft leaves only its bell. */
export function WatchButton({ project, thread, agents, now }: { project: string; thread: Thread; agents: Agent[]; now: number }) {
  const on = useWatched(project, thread.id);
  if (!on && !working(agents.filter(agent => !agent.gone && thread.sessions?.includes(agent.id)), now)) return null;
  // The 44 px height reaches over the line's padding; keeping the focus where it is leaves a phone's keyboard as it was.
  return <button type="button" data-watch aria-label="Tell me when this finishes" aria-pressed={on} title={on ? "Stop waiting for this" : "Tell me when this finishes"}
    onMouseDown={event => event.preventDefault()} onClick={event => { event.stopPropagation(); toggle(project, thread.id, !on); }}
    className={cn("-mb-2 -mr-3 -mt-5 ml-auto flex h-11 min-w-11 shrink-0 cursor-pointer items-baseline justify-end gap-1 rounded-md pb-2 pl-2 pr-3 pt-5 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:self-center",
      on ? "text-foreground [&_svg]:fill-current" : "text-muted-foreground hover:text-foreground")}>
    <Bell aria-hidden/><span className="max-md:group-data-drafting/line:-ml-1 max-md:group-data-drafting/line:w-0 max-md:group-data-drafting/line:overflow-hidden grid whitespace-nowrap text-left">
      {/* Both labels share one cell, so the longer one keeps the width. */}
      <span className={cn("col-start-1 row-start-1", on && "invisible")}>Tell me when done</span><span className={cn("col-start-1 row-start-1", !on && "invisible")}>Will tell you</span></span></button>;
}

/** The header's Add agent button for a session or thread. */
export function ThreadHeaderTools({ level, thread, paused, disabled, addAgent }: { level: string; paused: boolean; thread: Thread; disabled: boolean; addAgent: () => void }) {
  if (paused) return null;
  return <Button variant="ghost" size="icon" className={cn("max-md:hidden", level === "session" && "@max-[35rem]:hidden")} aria-label={"Add agent to " + (thread.title || "this thread")}
    title="Add agent to this thread" disabled={disabled} onClick={addAgent}><UserPlus/></Button>;
}
