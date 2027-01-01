"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ChevronRight, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { parseSelection } from "@/lib/selection.js";
import type { MergeAsk } from "../../lib/factory-home";
import { AUTO_MERGE_CHANGED, AutoMergeSetting } from "./auto-merge";
import { api } from "./chat-api";
import { DiffReview, type ReviewFile } from "./diff-review";
import { Counts } from "./tool-diff";
import { PrCollisionMatrix, type CollisionMatrix } from "./pr-collision-matrix";
import { Problem } from "./problem";

export type Gate = { merge: boolean; reason?: string };
/** Why the server would refuse each button; an empty list means it would act (lib/pr-flow.ts). */
export type Refusals = { auto: string[]; direct: string[] };
export type PrRow = {
  number: number; title: string; url: string; branch: string; headSha: string; additions: number; deletions: number;
  task: string | null; approved: boolean; ask?: MergeAsk; checks: string; gate: Gate; refusals?: Refusals; project: string; repo: string;
};
type Repo = { project: string; repo?: string; base?: string; error?: string };
type Flow = { prs: PrRow[]; repos: Repo[]; enabled: boolean; error?: string; collisions?: CollisionMatrix; /** When GitHub gave this list, on one shown while it is asked again. */ asOf?: number; /** No answer came: a list already shown stays, and the page asks again. */ lost?: boolean };

const LOST_RETRY_MS = 3_000;
const MATRIX_RETRY_MS = 3_000;
const keepList = (next: Flow) => (held: Flow | null) => next.lost && held && !held.error ? { ...held, lost: true } : next;
const SECTION = "mx-auto w-full max-w-3xl space-y-3";
const QUIET = "text-center text-sm text-muted-foreground";
const CHECK_LABEL = { success: "Checks green", pending: "Checks pending", failure: "Checks failing", none: "No checks" } satisfies Record<string, string>;

const onHashChange = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};
/** Every address but the PRs page is Home, the only other place that mounts this list. */
const hashHome = () => parseSelection(location.hash.replace(/^#/, "")).level !== "pull-requests";
/** The project the address names, or "" on Home and on a PRs page that names none. */
const hashProject = () => parseSelection(location.hash.replace(/^#/, "")).project;

/** A server refusal in words a person reads; other reasons read as the server words them. */
const PLAIN = new Map([
  ["the PR head is not approved", "not approved yet"],
  ["checks failure", "checks are failing"],
  ["checks pending", "checks are pending"],
  ["checks none", "no checks"],
]);
const plain = (reason: string) => PLAIN.get(reason) ?? reason;

/** What an empty list covers: the repository and branch asked, never a project that could not be listed. */
export function emptyText(repos: Repo[]) {
  const listed = repos.filter(repo => !repo.error);
  if (!repos.length) return "No GitHub repository to list.";
  if (!listed.length) return "";
  return listed.length === 1 ? `No open PRs into ${listed[0].base} in ${listed[0].repo}.` : `No open PRs in ${listed.length} repositories.`;
}

/** The phone's PR list: title, branch, linked task, approval, CI, and a read-only diff. Approve and land asks the server's forge gate. */
export function PrFlow() {
  const project = useSyncExternalStore(onHashChange, hashProject, () => "");
  const home = useSyncExternalStore(onHashChange, hashHome, () => false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; failedAt?: string }>({ text: "" });
  const query = project ? "project=" + encodeURIComponent(project) : "all=1";
  const load = useCallback(async (signal?: AbortSignal): Promise<Flow> => {
    const none = { prs: [], repos: [], enabled: false };
    try {
      const response = await fetch("/api/pr-flow?" + query, { cache: "no-store", signal });
      // An answer that is not JSON comes from a proxy whose server is away, which is no connection either.
      const body = await response.json();
      return (response.ok ? body : { ...none, error: body.error || "Could not list PRs" });
    } catch { return { ...none, error: "No connection", lost: true }; }
  }, [query]);
  // The list the server last read, at once and without asking GitHub; null when it holds none.
  const loadHeld = useCallback(async (): Promise<Flow | null> => {
    const body = await fetch("/api/pr-held?" + query, { cache: "no-store" }).then(response => response.ok ? response.json() : null).catch(() => null);
    return body?.asOf ? body : null;
  }, [query]);
  // A slow answer for the project just left must not replace the one on screen, nor hold one of the browser's six connections.
  useEffect(() => {
    let current = true;
    const left = new AbortController();
    setFlow(null);
    setResult({ text: "" });
    void loadHeld().then(last => { if (current && last) setFlow(now => now ?? last); });
    void load(left.signal).then(next => { if (current) setFlow(keepList(next)); });
    return () => { current = false; left.abort(); };
  }, [load, loadHeld]);
  // git compares the PRs behind the list, so the table is asked for until it is there.
  const unchecked = Boolean(flow && !flow.asOf && (flow.collisions?.checking || flow.collisions?.stale || flow.collisions?.failed));
  useEffect(() => {
    if (!unchecked || home) return;
    let current = true;
    const timer = setInterval(() => void loadHeld().then(last => {
      if (current && last) setFlow(now => now && now.prs.every((pr, i) => pr.headSha === last.prs[i]?.headSha) ? { ...now, collisions: last.collisions } : now);
    }), MATRIX_RETRY_MS);
    return () => { current = false; clearInterval(timer); };
  }, [unchecked, home, loadHeld]);

  const reload = useCallback(async () => {
    const next = await load();
    if (hashProject() === project) setFlow(keepList(next));
  }, [load, project]);
  // The connection has its own light, so a list that got no answer asks again without an error box.
  useEffect(() => {
    if (!flow?.lost) return;
    const timer = setTimeout(() => void reload(), LOST_RETRY_MS);
    return () => clearTimeout(timer);
  }, [flow, reload]);
  useEffect(() => {
    const changed = () => void reload();
    window.addEventListener(AUTO_MERGE_CHANGED, changed);
    return () => window.removeEventListener(AUTO_MERGE_CHANGED, changed);
  }, [reload]);

  async function approveAndLand(pr: PrRow, direct = false) {
    setBusy(true);
    setResult({ text: "" });
    try {
      const body = await api("pr-land", { project: pr.project, number: pr.number, headSha: pr.headSha, ...(direct ? { direct: true } : {}) });
      setResult({ text: `#${pr.number}: ${body.status}. ${body.detail}` });
    } catch (error) {
      setResult({ text: `#${pr.number}: ${(error as Error).message}`, failedAt: keyOf(pr) });
    } finally {
      setBusy(false);
      await reload();
    }
  }

  // Home names the list and links to it; only a PR the operator can land now keeps its card there.
  const heading = <h2 className="text-lg font-bold">
    <a href="#level=pull-requests" data-home-prs={flow?.prs.length} className="flex min-h-9 items-center gap-1 rounded-md hover:underline max-md:min-h-11">
      Pull requests{flow && !(flow.lost && flow.error) && (flow.error ? " · could not list" : ` · ${flow.prs.length} open`)}<ChevronRight aria-hidden className="size-3.5 max-md:ml-auto max-md:size-4"/>
    </a>
  </h2>;
  if (!flow && home) return <section aria-label="PR flow">{heading}</section>;
  if (!flow) return <section aria-label="PR flow" className={SECTION}><p role="status" className={cn(QUIET, "py-16")}>Loading PRs…</p></section>;
  const shown = home ? flow.prs.filter(pr => pr.gate.merge || (pr.approved && !pr.ask && pr.checks === "success")) : flow.prs;
  const numbers = flow.prs.map(pr => pr.number);
  const failed = flow.repos.filter(repo => repo.error), empty = emptyText(flow.repos);
  return <section aria-label="PR flow" className={SECTION}>
    {home ? heading : <AutoMergeSetting className="border-b pb-3"/>}
    {flow.asOf && <p role="status" className={QUIET}>Asking GitHub again. This list is from {new Date(flow.asOf).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>}
    {!home && flow.lost && flow.error && <p role="status" className={cn(QUIET, "py-16")}>No connection yet. Trying again…</p>}
    {!home && flow.error && !flow.lost && <Problem text={flow.error}><Button type="button" size="sm" variant="outline" className="max-md:min-h-11" onClick={() => void reload()}><RotateCw aria-hidden/>Retry</Button></Problem>}
    {!home && flow.prs.length === 0 && empty && !flow.error && <p className={cn(QUIET, "py-16")}>{empty}</p>}
    {/* The PR may have left the list since the click, and its card with it. */}
    {result.failedAt && !shown.some(pr => keyOf(pr) === result.failedAt) && <Problem text={result.text}/>}
    {shown.length > 0 && <ul className={home ? "space-y-3" : "divide-y border-b"}>{shown.map(pr =>
      <li key={keyOf(pr)} className={cn("flex min-w-0 flex-col gap-1.5 text-sm", home ? "rounded-2xl bg-card px-3 py-2.5 shadow-surface" : "py-4")}>
        {flow.repos.length > 1 && <div className="text-xs text-muted-foreground break-all">{pr.repo}</div>}
        <a href={pr.url} className="flex w-fit max-w-full items-center rounded-sm text-base font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring max-md:min-h-11"><span className="min-w-0 break-words">#{pr.number} {pr.title}</span></a>
        <div className="font-mono text-xs text-muted-foreground break-all">{pr.branch}</div>
        <div className="text-xs text-muted-foreground break-words">
          <span>{pr.task ? `Task ${pr.task}` : "No linked task"}</span> · <span>{pr.approved ? "Approved" : "Not approved"}</span> · <span>{CHECK_LABEL[pr.checks as keyof typeof CHECK_LABEL] ?? pr.checks}</span>
        </div>
        <div className="text-xs"><Counts added={pr.additions} removed={pr.deletions}/></div>
        <Diff pr={pr} base={flow.repos.find(repo => repo.project === pr.project)?.base}/>
        <Actions pr={pr} busy={busy} autoMerge={flow.enabled} land={direct => void approveAndLand(pr, direct)}/>
        {result.failedAt === keyOf(pr) && <div ref={intoView} className="scroll-my-3"><Problem text={result.text}/></div>}
      </li>)}</ul>}
    {!home && flow.collisions && <PrCollisionMatrix numbers={numbers} matrix={flow.collisions} />}
    {!home && failed.length > 0 && <details className="text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center">{failed.length === 1 ? `PRs not listed for ${failed[0].project}` : `PRs not listed for ${failed.length} projects`}</summary>
      <ul className="space-y-1">{failed.map(repo => <li key={repo.project} className="break-words">{repo.project}: {repo.error}</li>)}</ul>
    </details>}
    <p role="status" className="text-sm break-words">{!result.failedAt && result.text}</p>
  </section>;
}

const keyOf = (pr: PrRow) => pr.repo + "#" + pr.number;
const intoView = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

const refusalsOf = (pr: PrRow): Refusals => pr.refusals ?? { auto: pr.gate.reason ? [pr.gate.reason] : [], direct: [] };

/** The buttons the server would act on, and one line with every reason it would not when neither is live. */
function Actions({ pr, busy, autoMerge, land }: { pr: PrRow; busy: boolean; autoMerge: boolean; land: (direct: boolean) => void }) {
  const { auto, direct } = refusalsOf(pr);
  // A direct merge exists only while auto-merge is off (lib/pr-flow.ts); with it on, the gate decides.
  const approve = autoMerge && pr.gate.merge, merge = !autoMerge && direct.length === 0;
  // The sweep asks only once the PR is ready, so nothing but red or running checks stands between it and the answer.
  const asked = pr.checks !== "failure" && pr.checks !== "pending" ? pr.ask : undefined;
  if (asked === "merge") return <p className="text-xs">You answered Merge in Decisions. The factory merges it.</p>;
  if (asked === "waiting") return <p className="text-xs break-words">Ready: <a href="#level=inbox" className="inline-flex items-center underline underline-offset-4 max-md:min-h-11">answer Merge in Decisions</a></p>;
  // An approved PR with green checks that auto-merge refuses only for its risk.
  const landAnyway = autoMerge && !pr.gate.merge && pr.approved && !pr.ask && pr.checks === "success";
  if (!approve && !merge) return <div className="text-xs break-words">
    <p>Not ready: {(autoMerge ? auto : direct).map(plain).join(", ")}</p>
    {landAnyway && <p className="text-muted-foreground">To land it anyway, merge it on GitHub or turn auto-merge off.</p>}
  </div>;
  return <div className="flex flex-wrap gap-2">
    {approve && <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => land(false)}>Approve and land</Button>}
    {merge && <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => land(true)}>Merge now</Button>}
  </div>;
}

/** The read-only diff of one PR, loaded when opened. A file over the server's fold limit arrives without its lines. */
function Diff({ pr: { project, number, url, branch, headSha }, base }: { pr: PrRow; base?: string }) {
  const [files, setFiles] = useState<ReviewFile[] | null>(null);
  const [error, setError] = useState("");
  async function open(event: React.SyntheticEvent<HTMLDetailsElement>) {
    if (!event.currentTarget.open || files || error) return;
    try {
      const response = await fetch("/api/pr-flow/diff?" + new URLSearchParams({ project, number: String(number) }));
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load the diff");
      setFiles(body.files);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return <details onToggle={(event) => void open(event)} className="group/diff text-sm">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/diff:rotate-90 motion-reduce:transition-none"/>Diff
    </summary>
    {error && <p role="alert" className="text-destructive break-words">{error}</p>}
    {files && files.length === 0 && <p>No changed files.</p>}
    {files && files.length > 0 && <DiffReview files={files} url={url + "/files"}>
      <span className="block font-mono break-all">{branch} · {headSha.slice(0, 7)}{base && " → " + base}</span>
    </DiffReview>}
  </details>;
}
