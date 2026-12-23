"use client";
// The Diff tab: a thread's worktree against its base, following the session as it edits. A file-changing tool call in
// the activity feed (diffRevision) marks the shown diff out of date and refetches it after a short pause, so a burst of
// edits costs one read; a failed refresh keeps the last diff on screen and says how old it is.
// The picker narrows it to one turn of the session, between the worktree snapshots taken as that turn began and ended.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { Thread } from "@/lib/thread-groups";
import type { TurnCaveat, TurnRow } from "../../lib/turn-rows";
import { api } from "./chat-api";
import { NotesTray, useNotes, type NotesAgent } from "./diff-notes";
import { DiffReview, parseDiff } from "./diff-review";

// Edits usually arrive in bursts; waiting this long after the newest one reads the worktree once per burst.
export const REFRESH_DELAY_MS = 1500;

type Loaded = { text: string; head: string; base: string; at: number; revision: string; subject: string; caveats: TurnCaveat[] };
type DiffState = { loaded?: Loaded; loading: boolean; error?: string };

const CAVEATS = {
  moved: "The branch was rebased, merged or switched during this turn, so this can include commits the agent did not write.",
  shared: "Another session worked in the same folder during this turn, so this can include its edits.",
  skipped: "Untracked files over 512 KiB are left out.",
  elsewhere: "This turn ran in a different folder than the thread's worktree.",
  submodules: "Changes inside submodules and nested repositories are not shown.",
} satisfies Record<TurnCaveat, string>;

async function fetchDiff(project: string, thread: string, revision: string, fresh: boolean, session: string, turn: string): Promise<Omit<Loaded, "subject">> {
  const query = new URLSearchParams({ project, thread, rev: revision, ...(turn ? { session, turn } : {}), ...(fresh ? { fresh: "1" } : {}) });
  const response = await fetch("/api/thread-diff?" + query, { cache: "no-store" });
  const text = await response.text();
  if (!response.ok) throw new Error((() => { try { return JSON.parse(text).error; } catch { return text; } })() || "The diff is unavailable");
  const headers = response.headers;
  return { text, head: headers.get("X-Diff-Head") || "", base: headers.get("X-Diff-Base") || "", at: Number(headers.get("X-Diff-At")) || Date.now(), revision,
    caveats: (headers.get("X-Diff-Caveats") || "").split(",").filter((name): name is TurnCaveat => name in CAVEATS) };
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const minute = (at: number) => new Date(at).toLocaleString([], {
  hour: "2-digit", minute: "2-digit", ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { month: "short", day: "numeric" }),
});

// The session's recorded turns, newest first; read again when the session changes files or ends a turn.
function useTurns(project: string, thread: string, session: string, revision: string) {
  const [turns, setTurns] = useState<{ of: string; rows?: TurnRow[]; error?: string }>({ of: "" });
  const of = [project, thread, session].join("\0");
  useEffect(() => {
    if (!thread || !session) return;
    let live = true;
    fetch("/api/thread-diff?" + new URLSearchParams({ project, thread, session, list: "turns" }), { cache: "no-store" })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        if (live) setTurns({ of, rows: body.turns });
      })
      .catch(error => { if (live) setTurns(prev => ({ of, rows: prev.of === of ? prev.rows : undefined, error: (error as Error).message })); });
    return () => { live = false; };
  }, [project, thread, session, revision, of]);
  return turns.of === of ? turns : { of };
}

function TurnPicker({ turns, value, pick }: { turns: TurnRow[]; value: string; pick: (id: string) => void }) {
  const suffix = { ended: "", open: " (not ended)", unrecorded: " (not recorded)" };
  return <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">Changes from
    <select value={value} onChange={event => pick(event.target.value)}
      className="h-8 min-w-0 flex-1 truncate rounded-md border bg-card px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring max-md:h-11 max-md:text-base">
      <option value="">Whole branch</option>
      {turns.length > 0 && <optgroup label="One turn of this session">
        {turns.map(turn => <option key={turn.id} value={turn.id}>{minute(turn.at)}{suffix[turn.state]} · {turn.prompt || "No prompt"}</option>)}
      </optgroup>}
    </select>
  </label>;
}

// Opens the thread's branch as a ready-for-review PR into main; hidden when the thread already has an open PR.
function CreatePr({ project, thread }: { project: string; thread: Thread }) {
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<{ status: string; url: string } | null>(null);
  const [error, setError] = useState("");
  if (!thread.branch || thread.prs?.some(pr => pr.state === "open" || pr.state === "draft")) return null;
  async function create() {
    setBusy(true);
    setError("");
    try {
      const body = await api("create-pr", { project, thread: thread.id });
      setOpened({ status: body.status, url: body.url });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    {opened
      ? <a href={opened.url} target="_blank" rel="noreferrer noopener" className="break-all underline">{opened.status}: {opened.url}</a>
      : <Button type="button" variant="outline" className="max-md:min-h-11" disabled={busy} onClick={create}>{busy ? "Opening PR…" : "Create PR"}</Button>}
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
  </div>;
}

/** revision: the thread sessions' newest file-changing activity (web/lib/diff-revision.js); a change refreshes the diff. */
export function DiffView({ project, thread, revision = "", session = "", agent }: { project: string; thread?: Thread; revision?: string; session?: string; agent?: NotesAgent }) {
  const [state, setState] = useState<DiffState>({ loading: true });
  const [manual, setManual] = useState(0);
  const id = thread?.id || "";
  const { rows, error: turnsError } = useTurns(project, id, session, revision);
  const turns = rows ?? [];
  const [picked, setPicked] = useState({ session: "", turn: "" });
  const turnId = picked.session === session ? picked.turn : "";
  const turn = turns.find(item => item.id === turnId);
  const unrecorded = turn?.state === "unrecorded";
  const subject = [project, id, session, turnId].join("\0");
  // A diff read for another pick never shows under this one.
  const loaded = state.loaded?.subject === subject ? state.loaded : undefined;
  const text = loaded?.text ?? "";
  const files = useMemo(() => parseDiff(text), [text]);
  // The thread and Refresh count the last effect ran for, and the newest request whose answer has been applied.
  const last = useRef({ id: "", manual: 0, sent: 0, applied: 0 });
  useEffect(() => {
    if (!id || unrecorded) return;
    const seen = last.current;
    const same = seen.id === subject;
    const forced = same && manual !== seen.manual;
    seen.id = subject;
    seen.manual = manual;
    if (!same) setState({ loading: true });
    const timer = setTimeout(() => {
      const request = ++seen.sent;
      const current = () => seen.id === subject && request > seen.applied;
      setState(prev => ({ ...prev, loading: true }));
      fetchDiff(project, id, revision, forced, session, turnId).then(
        loaded => { if (current()) { seen.applied = request; setState({ loaded: { ...loaded, subject }, loading: false }); } },
        error => { if (current()) { seen.applied = request; setState(prev => ({ ...prev, loading: false, error: (error as Error).message })); } });
    }, same && !forced ? REFRESH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [project, id, revision, manual, session, turnId, unrecorded, subject]);
  const notes = useNotes([project, id, session], files, turn, Boolean(loaded));
  if (!thread) return <Empty>This session belongs to no thread, so there is no branch to diff.</Empty>;
  const { error } = state;
  const loading = state.loading || (Boolean(state.loaded) && !loaded);
  const refresh = <Button type="button" variant="ghost" size="sm" className="max-md:min-h-11" disabled={loading} onClick={() => setManual(count => count + 1)}>
    <RotateCw aria-hidden className={cn(loading && "animate-spin motion-reduce:animate-none")}/>Refresh</Button>;
  const picker = <div className="flex min-w-0 flex-col gap-1">
    <TurnPicker turns={turns} value={turnId} pick={next => setPicked({ session, turn: next })}/>
    {turnsError && <p role="alert" className="text-xs text-destructive">The turns could not be listed: {turnsError}</p>}
    {!turnsError && rows?.length === 0 && <p className="text-xs text-muted-foreground">No turn of this session is recorded yet, so only the whole branch can be shown.</p>}
  </div>;
  const frame = (content: ReactNode) => <div className="flex min-w-0 flex-col gap-2 p-3" aria-busy={loading}>
    {picker}
    {content}
    {agent && <NotesTray key={session} notes={notes} agent={agent}/>}
  </div>;
  if (unrecorded) return frame(<div className="flex flex-col items-start gap-2 py-4 text-sm">
    <p>There is no diff for this turn: {turn.reason}.</p>
    <p className="text-muted-foreground">The whole branch shows every change that reached this worktree.</p>
    <Button type="button" variant="outline" className="max-md:min-h-11" onClick={() => setPicked({ session, turn: "" })}>Show the whole branch</Button>
  </div>);
  if (!loaded) return frame(loading ? <Empty>Loading the diff…</Empty>
    : <div className="flex flex-col items-start gap-2 py-4 text-sm"><p role="alert" className="text-destructive">{error}</p>{refresh}</div>);
  // An ended turn cannot change any more.
  const stale = loaded.revision !== revision && turn?.state !== "ended";
  const base = loaded.base || thread.baseRef || "the base branch";
  const status = loading ? "Refreshing…" : stale ? "The session changed files since this diff" : "Updated " + clock(loaded.at);
  return frame(<>
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <span role="status" data-diff-state={loading ? "refreshing" : stale ? "stale" : "current"} className={cn("min-w-0 flex-1", stale && !loading && "font-medium text-foreground")}>{status}</span>
      {refresh}
    </div>
    {error && <p role="alert" className="text-xs text-destructive">Refresh failed: {error}. Showing the diff from {clock(loaded.at)}.</p>}
    {!turn && <CreatePr project={project} thread={thread}/>}
    {turn && <p className="text-xs text-muted-foreground">Everything that changed in this folder during the turn, whoever changed it.</p>}
    {loaded.caveats.length > 0 && <ul className="flex flex-col gap-1 text-xs">{loaded.caveats.map(name => <li key={name}>{CAVEATS[name]}</li>)}</ul>}
    {!files.length && <Empty>{turn ? "This turn changed no files." : <>Nothing has changed against {base} yet.</>}</Empty>}
    {files.length > 0 && <div className={cn("min-w-0 transition-opacity motion-reduce:transition-none", (stale || error) && "opacity-70")}>
      <DiffReview files={files} notes={agent && notes}>
        {turn ? <> {turn.endAt ? `in the turn from ${minute(turn.at)} to ${minute(turn.endAt)}` : `since this turn began at ${minute(turn.at)}; its end is not recorded`}</>
          : <>{" "}against <span className="font-mono">{base}</span></>}
        {loaded.head && <> at <span className="font-mono" title={loaded.head}>{loaded.head.slice(0, 7)}</span></>}
      </DiffReview>
    </div>}
  </>);
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-3 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}
