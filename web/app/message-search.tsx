"use client";
// Search messages: one box over every project's operator and agent messages, and the results that open them.
import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { AgentName } from "./agent-mark";
import { api } from "./chat-api";
import { ago, clock, peerOf } from "./chat-shared";

type Hit = {
  id: string; project: string; time: number; session: string; sender: string;
  thread: { id: string; title: string } | null; parts: { text: string; hit?: boolean }[];
};
type Answer = { query: string; hits: Hit[]; more: boolean; pending: number; error?: string };

const TYPING_MS = 200;
// While older history is still being indexed, the same words are asked again this often.
const INDEXING_MS = 1500;
const NONE: Answer = { query: "", hits: [], more: false, pending: 0 };

function status(query: string, answer: Answer): string {
  if (!query) return "Finds messages in every project, ended and cleared chats included. Put a phrase in quotes.";
  if (answer.query !== query) return "Searching…";
  if (answer.error) return "Search failed: " + answer.error;
  const indexing = answer.pending > 0 ? " Older messages are still being indexed." : "";
  if (!answer.hits.length) return `No message holds ${query}.` + indexing;
  if (answer.more) return `The newest ${answer.hits.length} matches. Add a word to narrow them.` + indexing;
  return answer.hits.length + (answer.hits.length === 1 ? " match." : " matches.") + indexing;
}

function Result({ hit, now, open }: { hit: Hit; now: number; open: () => void }) {
  const at = hit.time * 1000;
  return <li>
    <button type="button" data-hit={hit.id} onClick={open}
      className="flex min-h-11 w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-2 text-left hover:bg-accent focus-visible:-outline-offset-2">
      <span className="flex w-full min-w-0 items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{hit.thread ? hit.thread.title || "Untitled thread" : hit.session ? "Session chat" : "Project chat"}</span>
        <time className="shrink-0 text-xs tabular-nums text-muted-foreground" dateTime={new Date(at).toISOString()} title={clock.format(at)}>{ago(at, now)}</time>
      </span>
      <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {hit.sender === "operator" ? <span className="shrink-0">Operator</span> : <AgentName address={hit.sender} className="shrink-0"/>}
        <span aria-hidden>·</span><span className="min-w-0 truncate">{hit.project}</span>
      </span>
      <span className="line-clamp-3 text-sm [overflow-wrap:anywhere]">
        {hit.parts.map((part, place) => part.hit ? <mark key={place} className="rounded-sm bg-foreground/15 font-semibold text-foreground">{part.text}</mark> : part.text)}
      </span>
    </button>
  </li>;
}

/** The Search messages button, an icon alone on a phone's Home, and its dialog, a sheet on a phone. The words stay typed for the next look. */
export function MessageSearch({ now, navigate, icon = false }: { icon?: boolean; now: number; navigate: (next: Record<string, unknown>) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState(NONE);
  const query = text.trim();
  useEffect(() => {
    if (!open || !query) return;
    // A newer keystroke aborts the request, and the server skips a search that has not started.
    const replaced = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const next: Answer = await api("search", { query }, undefined, replaced.signal).then(
        (result: Omit<Answer, "query">) => ({ ...result, query }), (error: Error) => ({ ...NONE, query, error: error.message }));
      if (replaced.signal.aborted) return;
      setAnswer(next);
      if (next.pending > 0) timer = setTimeout(ask, INDEXING_MS);
    };
    timer = setTimeout(ask, TYPING_MS);
    return () => { replaced.abort(); clearTimeout(timer); };
  }, [open, query]);
  function go(hit: Hit) {
    setOpen(false);
    const where = hit.thread ? { level: "thread", thread: hit.thread.id }
      : hit.session ? { level: "session", harness: peerOf(hit.session), session: hit.session } : { level: "project" };
    navigate({ project: hit.project, ...where, at: hit.id });
  }
  // The last answer stays up while the next one loads, so the list does not blink at every key.
  const hits = query ? answer.hits : [];
  return <Dialog open={open} onOpenChange={next => setOpen(next)} presentation="auto">
    {icon ? <DialogTrigger aria-label="Search messages" className="-my-2 grid size-11 shrink-0 place-items-center rounded-lg hover:bg-accent"><Search aria-hidden className="size-5"/></DialogTrigger>
      : <DialogTrigger className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent max-md:min-h-11">
        <Search aria-hidden className="size-4 text-muted-foreground"/>Search messages
      </DialogTrigger>}
    <DialogContent initialFocus="#message-search"
      className="flex-col gap-2 bg-popover p-3 text-sm text-popover-foreground shadow-raised outline-none backdrop:bg-black/40 data-open:flex data-[presentation=dialog]:mx-auto data-[presentation=dialog]:mt-[10dvh] data-[presentation=dialog]:max-h-[75dvh] data-[presentation=dialog]:w-[min(40rem,calc(100vw-2rem))] data-[presentation=dialog]:rounded-xl data-[presentation=sheet]:h-[85dvh] data-[presentation=sheet]:rounded-t-xl">
      <div className="flex items-center justify-between gap-2 pl-1">
        <DialogTitle className="text-base font-semibold">Search messages</DialogTitle>
        <DialogClose aria-label="Close search" className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-11"><X aria-hidden className="size-4"/></DialogClose>
      </div>
      <Field className="flex flex-col gap-1">
        <FieldLabel className="px-1 text-xs text-muted-foreground">Words or a “phrase”</FieldLabel>
        <Input id="message-search" type="search" enterKeyHint="search" autoComplete="off" spellCheck={false} maxLength={200} value={text} onChange={event => setText(event.target.value)}
          onFocus={event => event.target.select()} className="min-h-11 w-full rounded-md border bg-background px-3 text-base"/>
      </Field>
      <p role="status" className="px-1 text-xs text-muted-foreground">{status(query, answer)}</p>
      {/* Dragging the results takes focus off the box, so a phone's keyboard closes and uncovers the last ones. */}
      <ul aria-label="Matching messages" tabIndex={-1} onTouchMove={event => { if (document.activeElement?.id === "message-search") event.currentTarget.focus({ preventScroll: true }); }} className="-mx-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 outline-none empty:hidden">
        {hits.map(hit => <Result key={hit.project + ":" + hit.id} hit={hit} now={now} open={() => go(hit)}/>)}
      </ul>
    </DialogContent>
  </Dialog>;
}
