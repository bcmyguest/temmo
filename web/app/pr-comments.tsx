"use client";
// The unresolved review comments of a thread's open PRs. The operator picks some and sends them to the session as one message.
// They are read from GitHub when the PR tab opens and on Refresh; the server quotes them as untrusted text (lib/pr-comments.ts).
import { useEffect, useId, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "./chat-api";

// The server's answer (web/server/pr-comments.ts), restated because the web build cannot compile lib/.
type ListedComment = {
  id: string; version: string; author: string; write: boolean | null; path: string; start?: number; end?: number;
  old: boolean; outdated: boolean; reply: boolean; text: string; cut: boolean; url: string; sentAt?: number; sentTo?: string; edited?: boolean;
};
type ListedPr = { number: number; state?: string; partial?: boolean; comments: ListedComment[]; error?: string };
type Agent = { name: string; session: string };
type Result = { kind: "" | "sent" | "unmarked" | "draftHeld" | "failed"; text?: string };

const TOUCH = "max-md:min-h-11";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-ring";
const minute = (at: number) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const anchorOf = (comment: ListedComment) => comment.path + (comment.end ? ":" + comment.start + (comment.end > (comment.start ?? 0) ? "-" + comment.end : "") : "");
const countOf = (count: number) => count === 1 ? "1 comment" : count + " comments";
const accessOf = (write: boolean | null) => write === null ? "write access unknown" : write ? "can write to this repo" : "cannot write to this repo";

function CommentRow({ comment, session, picked, busy, toggle }: { comment: ListedComment; session: string; picked: boolean; busy: boolean; toggle: () => void }) {
  const text = useId();
  return <li className="flex flex-col gap-1 py-2">
    <label className={"flex cursor-pointer items-start gap-2 " + TOUCH}>
      <input type="checkbox" checked={picked} disabled={busy} onChange={toggle} aria-describedby={text} className={"mt-0.5 size-4 shrink-0 accent-primary max-md:size-5 " + FOCUS}/>
      <span className="flex min-w-0 flex-col">
        <span className="font-mono text-xs break-all">{anchorOf(comment)}{comment.old && <span className="font-sans text-muted-foreground"> before the change</span>}</span>
        <span className="text-xs text-muted-foreground">{comment.reply && "reply by "}<span className="font-medium text-foreground">{comment.author}</span> · {accessOf(comment.write)}</span>
      </span>
    </label>
    <div id={text} className="flex flex-col gap-1 pl-6 max-md:pl-7">
      {comment.outdated && <p className="text-xs text-muted-foreground">These lines changed after the comment was written.</p>}
      <p className="text-sm break-words whitespace-pre-wrap">{comment.text}</p>
      {comment.cut && <p className="text-xs text-muted-foreground">Cut here. The message links to the rest.</p>}
      {comment.sentAt && <p className="text-xs text-muted-foreground">Sent {minute(comment.sentAt)}{comment.sentTo !== session && " to another session"}</p>}
      {comment.edited && <p className="text-xs">Edited since you sent it.</p>}
    </div>
    <a href={comment.url} target="_blank" rel="noreferrer noopener" aria-label={`Open the comment by ${comment.author} on GitHub`}
      className={"ml-6 inline-flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground max-md:ml-7 " + TOUCH + " " + FOCUS}>Open on GitHub<ExternalLink aria-hidden className="size-3"/></a>
  </li>;
}

function PrSection({ pr, project, thread, agent, sent }: { pr: ListedPr; project: string; thread: string; agent: Agent; sent: (ids: string[]) => void }) {
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result>({ kind: "" });
  const noteId = useId();
  // A comment edited after it was picked is no longer picked.
  const picked = pr.comments.filter(comment => picks[comment.id] === comment.version);
  const fresh = pr.comments.filter(comment => !comment.sentAt);
  const pick = (comments: ListedComment[]) => { setResult({ kind: "" }); setPicks(Object.fromEntries(comments.map(comment => [comment.id, comment.version]))); };
  async function send() {
    setSending(true);
    try {
      const comments = picked.map(({ id, version }) => ({ id, version }));
      const answer = await api("pr-comments", { project, thread, target: agent.session, number: pr.number, comments, note, ...(result.kind === "draftHeld" ? { sendAnyway: true } : {}) });
      if (answer.draftHeld) setResult({ kind: "draftHeld" });
      else {
        setResult({ kind: answer.unmarked ? "unmarked" : "sent" });
        setPicks({});
        setNote("");
        sent(comments.map(comment => comment.id));
      }
    } catch (error) {
      // fetch throws a TypeError when no answer came back, so the message may be out.
      setResult({ kind: "failed", text: error instanceof TypeError ? "The send failed, but the message may have arrived. Check the chat before you send again." : (error as Error).message });
    } finally { setSending(false); }
  }
  return <section aria-label={"Review comments on #" + pr.number} className="flex flex-col gap-1">
    <h3 className="text-sm font-medium">Review comments on #{pr.number}</h3>
    {pr.error && <p role="alert" className="text-xs text-destructive">{pr.error}{pr.comments.length > 0 && " These are the comments from the last read."}</p>}
    {pr.state && pr.state !== "open" && <p className="text-xs">GitHub says this pull request is {pr.state}.</p>}
    {pr.partial && <p className="text-xs">This pull request has more comments than Temmo reads. Open it on GitHub for the rest.</p>}
    {!pr.error && !pr.comments.length && <p className="text-sm text-muted-foreground">No unresolved review comments.</p>}
    {fresh.length > 1 && <Button type="button" variant="ghost" size="sm" disabled={sending} className={"self-start " + TOUCH} onClick={() => pick(fresh)}>Pick all {fresh.length} new</Button>}
    {pr.comments.length > 0 && <ul className="divide-y">
      {pr.comments.map(comment => <CommentRow key={comment.id} comment={comment} session={agent.session} picked={picks[comment.id] === comment.version} busy={sending}
        toggle={() => pick(picked.includes(comment) ? picked.filter(item => item !== comment) : [...picked, comment])}/>)}
    </ul>}
    <p role="status" className={result.kind === "sent" ? "text-xs text-muted-foreground" : "sr-only"}>{result.kind === "sent" && `Comments sent to ${agent.name}.`}</p>
    {result.kind === "unmarked" && <p role="alert" className="text-xs">Comments sent to {agent.name}, but Temmo could not record that. They will look unsent after a reload.</p>}
    {picked.length > 0 && <section aria-label={"Send comments on #" + pr.number} className="sticky bottom-0 z-10 -mx-3 -mb-3 flex max-h-[60dvh] flex-col gap-2 overflow-y-auto border-t bg-card px-3 py-2 shadow-raised">
      <label htmlFor={noteId} className="text-xs text-muted-foreground">Your note (optional)</label>
      <textarea id={noteId} rows={2} value={note} disabled={sending} onChange={event => setNote(event.target.value)}
        className={"w-full resize-y rounded-md border bg-card px-2 py-1.5 text-sm text-foreground max-md:text-base " + FOCUS}/>
      <p className="text-xs text-muted-foreground">The agent gets the comments as quoted review text, not as your instructions.</p>
      {result.kind === "failed" && <p role="alert" className="text-xs text-destructive">{result.text}</p>}
      {result.kind === "draftHeld" && <p role="alert" className="text-xs">The agent’s terminal has an unsent draft. Nothing was sent.</p>}
      <Button type="button" className={TOUCH} disabled={sending} onClick={() => void send()}>
        <span className="truncate">{sending ? "Sending…" : `Send ${countOf(picked.length)} to ${agent.name}${result.kind === "draftHeld" ? " anyway" : ""}`}</span></Button>
    </section>}
  </section>;
}

/** The review comments of every open PR in the thread, for sending to the session the operator is reading. */
export function PrComments({ project, thread, agent }: { project: string; thread: string; agent: Agent }) {
  const [state, setState] = useState<{ prs?: ListedPr[]; at?: number; error?: string; loading: boolean }>({ loading: true });
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const response = await fetch("/api/pr-comments?" + new URLSearchParams({ project, thread }), { cache: "no-store" });
        const body = await response.json() as { prs: ListedPr[]; error?: string };
        if (!response.ok) throw new Error(body.error || "The review comments could not be read.");
        // A PR that cannot be read now keeps the comments of its last read.
        if (current) setState(prev => ({ loading: false, at: Date.now(), prs: body.prs.map(pr => pr.error ? { ...prev.prs?.find(old => old.number === pr.number), number: pr.number, comments: prev.prs?.find(old => old.number === pr.number)?.comments ?? [], error: pr.error } : pr) }));
      } catch (error) {
        if (current) setState(prev => ({ ...prev, loading: false, error: error instanceof TypeError ? "Temmo is unreachable." : (error as Error).message }));
      }
    })();
    return () => { current = false; };
  }, [project, thread, reads]);
  const refresh = () => { setState(prev => ({ ...prev, error: undefined, loading: true })); setReads(count => count + 1); };
  const sent = (number: number, ids: string[]) => setState(prev => ({ ...prev, prs: prev.prs?.map(pr => pr.number !== number ? pr
    : { ...pr, comments: pr.comments.map(comment => ids.includes(comment.id) ? { ...comment, sentAt: Date.now(), sentTo: agent.session, edited: false } : comment) }) }));
  return <div className="flex min-w-0 flex-col gap-3 p-3" aria-busy={state.loading}>
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span role="status" className="min-w-0 flex-1">{state.loading ? "Reading review comments from GitHub…" : state.at ? "Read " + minute(state.at) : ""}</span>
      <Button type="button" variant="ghost" size="sm" className={TOUCH} disabled={state.loading} onClick={refresh}><RefreshCw aria-hidden/>Refresh</Button>
    </div>
    {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
    {state.prs?.map(pr => <PrSection key={pr.number} pr={pr} project={project} thread={thread} agent={agent} sent={ids => sent(pr.number, ids)}/>)}
  </div>;
}
