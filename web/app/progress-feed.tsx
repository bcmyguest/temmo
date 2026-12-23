"use client";
// Recent progress: agents' milestone posts (send_to_all progress=true) across projects, newest first, each linking to its thread or session.
import { ageOf } from "@/lib/task-board";
import { selectionHash } from "@/lib/selection";
import { openSessionPick } from "@/lib/session-panel-route";

export type ProgressPost = { id: string; time: number; from: string; body: string; project: string; thread?: { id: string; title: string } };
type Agent = { id: string; name?: string; project?: string };

const peerOf = (address: string) => address.split("#")[0];

/** Where a post links: its thread when the session sits in one, else the session's chat. */
function placeOf(post: ProgressPost) {
  return post.thread ? selectionHash({ project: post.project, level: "thread", thread: post.thread.id })
    : selectionHash(openSessionPick({ project: post.project, harness: peerOf(post.from), session: post.from }));
}

export function ProgressFeed({ posts, agents = [], now }: { posts: ProgressPost[]; agents?: Agent[]; now: number }) {
  const names = new Map(agents.map(agent => [agent.id, agent.name]));
  return <section aria-label="Recent progress" className="flex min-w-0 flex-col gap-3">
    <h2 className="text-sm font-medium text-muted-foreground">Newest first · {posts.length}</h2>
    {!posts.length && <p className="text-sm text-muted-foreground">No progress posts yet. Agents post milestones in AFK mode.</p>}
    {posts.length > 0 && <ol className="flex min-w-0 flex-col divide-y rounded-2xl bg-card shadow-surface px-3 [overflow-wrap:anywhere]">
      {posts.map(post => <li key={post.project + ":" + post.id} className="flex min-w-0 flex-col gap-1 py-2.5">
        <p className="text-xs text-muted-foreground">
          {post.project}{" · "}<a data-tap className="relative underline" href={"#" + placeOf(post)}>{post.thread?.title || names.get(post.from) || post.from}</a>
          {post.thread && <> · {names.get(post.from) || post.from}</>}
          {" · "}<time dateTime={new Date(post.time * 1000).toISOString()} title={new Date(post.time * 1000).toLocaleString()}>{ageOf(post.time * 1000, now)} ago</time>
        </p>
        <p className="whitespace-pre-wrap text-sm">{post.body}</p>
      </li>)}
    </ol>}
  </section>;
}
