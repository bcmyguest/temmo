"use client";
// Recent progress: the milestone posts agents sent to all (progress=true), across projects, grouped by day, newest first.
import { ChevronRight } from "lucide-react";
import { ageOf } from "@/lib/task-board";
import { selectionHash } from "@/lib/selection";
import { openSessionPick } from "@/lib/session-panel-route";

export type ProgressPost = { id: string; time: number; from: string; body: string; project: string; thread?: { id: string; title: string } };
type Agent = { id: string; name?: string; project?: string };

const DAY = 86_400_000;
const peerOf = (address: string) => address.split("#")[0];

/** Where a post links: its thread when the session sits in one, else the session's chat. */
function placeOf(post: ProgressPost) {
  return post.thread ? selectionHash({ project: post.project, level: "thread", thread: post.thread.id })
    : selectionHash(openSessionPick({ project: post.project, harness: peerOf(post.from), session: post.from }));
}

/** The day heading a post sits under: Today, Yesterday, or its date. */
function dayOf(time: number, now: number) {
  const day = new Date(time).toDateString();
  if (day === new Date(now).toDateString()) return "Today";
  if (day === new Date(now - DAY).toDateString()) return "Yesterday";
  return new Date(time).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

/** The posts (already newest first) in runs under one day heading each. */
function byDay(posts: ProgressPost[], now: number) {
  const days = new Map<string, ProgressPost[]>();
  for (const post of posts) {
    const label = dayOf(post.time * 1000, now);
    days.set(label, [...(days.get(label) ?? []), post]);
  }
  return [...days];
}

export function ProgressFeed({ posts, agents = [], now }: { posts: ProgressPost[]; agents?: Agent[]; now: number }) {
  const names = new Map(agents.map(agent => [agent.id, agent.name]));
  return <section aria-label="Recent progress" className="flex min-w-0 flex-col gap-3">
    <h2 className="flex items-baseline gap-2 text-sm font-medium">Updates your agents posted <span className="text-muted-foreground">{posts.length}</span></h2>
    {!posts.length && <p className="text-sm text-muted-foreground">Nothing posted yet. Agents post here at each milestone while you are Away (set it in the header).</p>}
    {byDay(posts, now).map(([label, items]) => <div key={label} className="flex min-w-0 flex-col gap-1.5">
      <h3 className="px-1 text-xs font-medium text-muted-foreground">{label}</h3>
      <ul className="flex min-w-0 flex-col divide-y rounded-2xl bg-card shadow-surface px-3 [overflow-wrap:anywhere]">
        {items.map(post => <li key={post.project + ":" + post.id}>
          <a data-tap href={"#" + placeOf(post)} className="flex min-h-11 min-w-0 items-start gap-2.5 py-2.5 text-sm hover:bg-accent">
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                {post.project}{" · "}{post.thread?.title || names.get(post.from) || post.from}
                {post.thread && <> · {names.get(post.from) || post.from}</>}
                {" · "}<time dateTime={new Date(post.time * 1000).toISOString()} title={new Date(post.time * 1000).toLocaleString()}>{ageOf(post.time * 1000, now)} ago</time>
              </span>
              <span className="whitespace-pre-wrap">{post.body}</span>
            </span>
            <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
          </a>
        </li>)}
      </ul>
    </div>)}
  </section>;
}
