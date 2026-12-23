"use client";
// The Diff tab: a thread's worktree against its base, following the session as it edits. A file-changing tool call in
// the activity feed (diffRevision) marks the shown diff out of date and refetches it after a short pause, so a burst of
// edits costs one read; a failed refresh keeps the last diff on screen and says how old it is.
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, RotateCw } from "lucide-react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { Thread } from "@/lib/thread-groups";
import { api } from "./chat-api";
import { Counts } from "./tool-diff";

const PatchDiff = lazy(() => import("@pierre/diffs/react").then(mod => ({ default: mod.PatchDiff })));
const DIFF_OPTIONS = { overflow: "wrap", disableFileHeader: true, theme: { dark: "github-dark", light: "github-light" }, diffStyle: "unified" };
const FILE_START = /^diff --git /m;
// Edits usually arrive in bursts; waiting this long after the newest one reads the worktree once per burst.
export const REFRESH_DELAY_MS = 1500;

type DiffFile = { path: string; text: string; added: number; removed: number };
type Loaded = { text: string; head: string; base: string; at: number; revision: string };
type DiffState = { loaded?: Loaded; loading: boolean; error?: string };

// Shows the fallback when the lazy diff chunk fails to load or render.
class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** One file per `diff --git` header, with its path and line counts. */
export function splitPatch(text: string): DiffFile[] {
  return text.split(FILE_START).filter(Boolean).map(chunk => {
    const body = "diff --git " + chunk;
    const lines = body.split("\n");
    const target = lines.find(line => line.startsWith("+++ "))?.slice(4).replace(/^b\//, "");
    const source = lines.find(line => line.startsWith("--- "))?.slice(4).replace(/^a\//, "");
    const header = /^diff --git a\/(.+?) b\//.exec(lines[0])?.[1] || "";
    const path = target && target !== "/dev/null" ? target : source && source !== "/dev/null" ? source : header;
    const hunk = lines.findIndex(line => line.startsWith("@@"));
    const changed = hunk < 0 ? [] : lines.slice(hunk);
    return { path, text: body, added: changed.filter(line => line.startsWith("+")).length, removed: changed.filter(line => line.startsWith("-")).length };
  });
}

async function fetchDiff(project: string, thread: string, revision: string, fresh: boolean): Promise<Loaded> {
  const query = new URLSearchParams({ project, thread, rev: revision, ...(fresh ? { fresh: "1" } : {}) });
  const response = await fetch("/api/thread-diff?" + query, { cache: "no-store" });
  const text = await response.text();
  if (!response.ok) throw new Error((() => { try { return JSON.parse(text).error; } catch { return text; } })() || "The diff is unavailable");
  const headers = response.headers;
  return { text, head: headers.get("X-Diff-Head") || "", base: headers.get("X-Diff-Base") || "", at: Number(headers.get("X-Diff-At")) || Date.now(), revision };
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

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
export function DiffView({ project, thread, revision = "" }: { project: string; thread?: Thread; revision?: string }) {
  const [state, setState] = useState<DiffState>({ loading: true });
  const [manual, setManual] = useState(0);
  const { resolvedTheme } = useTheme();
  const options = useMemo(() => ({ ...DIFF_OPTIONS, themeType: resolvedTheme === "light" ? "light" : "dark" }), [resolvedTheme]);
  const id = thread?.id || "";
  // The thread and Refresh count the last effect ran for, and the newest request whose answer has been applied.
  const last = useRef({ id: "", manual: 0, sent: 0, applied: 0 });
  useEffect(() => {
    if (!id) return;
    const seen = last.current;
    const sameThread = seen.id === project + "\0" + id;
    const forced = sameThread && manual !== seen.manual;
    seen.id = project + "\0" + id;
    seen.manual = manual;
    if (!sameThread) setState({ loading: true });
    const timer = setTimeout(() => {
      const request = ++seen.sent;
      const current = () => seen.id === project + "\0" + id && request > seen.applied;
      setState(prev => ({ ...prev, loading: true }));
      fetchDiff(project, id, revision, forced).then(
        loaded => { if (current()) { seen.applied = request; setState({ loaded, loading: false }); } },
        error => { if (current()) { seen.applied = request; setState(prev => ({ ...prev, loading: false, error: (error as Error).message })); } });
    }, sameThread && !forced ? REFRESH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [project, id, revision, manual]);
  if (!thread) return <Empty>This session belongs to no thread, so there is no branch to diff.</Empty>;
  const { loaded, loading, error } = state;
  const refresh = <Button type="button" variant="ghost" size="sm" className="max-md:min-h-11" disabled={loading} onClick={() => setManual(count => count + 1)}>
    <RotateCw aria-hidden className={cn(loading && "animate-spin motion-reduce:animate-none")}/>Refresh</Button>;
  if (!loaded) {
    if (loading) return <Empty>Loading the diff…</Empty>;
    return <div className="flex flex-col items-start gap-2 px-3 py-4 text-sm"><p role="alert" className="text-destructive">{error}</p>{refresh}</div>;
  }
  const stale = loaded.revision !== revision;
  const files = splitPatch(loaded.text);
  const base = loaded.base || thread.baseRef || "the base branch";
  const status = loading ? "Refreshing…" : stale ? "The session changed files since this diff" : "Updated " + clock(loaded.at);
  return <div className="flex min-w-0 flex-col gap-2 p-3" aria-busy={loading}>
    <div className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
      <p className="min-w-0 break-words">
        {files.length ? <>{files.length} file{files.length === 1 ? "" : "s"} changed</> : "No changes"} against <span className="font-mono">{base}</span>
        {loaded.head && <> at <span className="font-mono" title={loaded.head}>{loaded.head.slice(0, 7)}</span></>}
      </p>
      <div className="flex min-w-0 items-center gap-2">
        <span role="status" data-diff-state={loading ? "refreshing" : stale ? "stale" : "current"} className={cn("min-w-0 flex-1", stale && !loading && "font-medium text-foreground")}>{status}</span>
        {refresh}
      </div>
    </div>
    {error && <p role="alert" className="text-xs text-destructive">Refresh failed: {error}. Showing the diff from {clock(loaded.at)}.</p>}
    <CreatePr project={project} thread={thread}/>
    {!files.length && <Empty>Nothing has changed against {base} yet.</Empty>}
    <div className={cn("flex min-w-0 flex-col gap-2 transition-opacity motion-reduce:transition-none", (stale || error) && "opacity-70")}>
      {files.map(file => {
        const plain = <pre className="overflow-x-auto px-2.5 py-1.5 font-mono text-xs">{file.text}</pre>;
        return <details key={file.path} open={files.length <= 8} className="group min-w-0 overflow-hidden rounded-md border bg-card text-xs">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 group-open:border-b [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"/>
            <span className="min-w-0 flex-1 truncate font-mono" title={file.path}>{file.path}</span>
            <Counts added={file.added} removed={file.removed} className=""/>
          </summary>
          <Boundary fallback={plain}>
            <Suspense fallback={plain}>
              <div className="min-w-0 [&_pre]:text-xs"><PatchDiff patch={file.text} options={options as never} disableWorkerPool/></div>
            </Suspense>
          </Boundary>
        </details>;
      })}
    </div>
  </div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-3 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}
