"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { parseSelection } from "@/lib/selection.js";
import { api } from "./chat-api";
import { DiffReview, type ReviewFile } from "./diff-review";
import { Counts } from "./tool-diff";
import { PrCollisionMatrix, type CollisionMatrix } from "./pr-collision-matrix";

export type Gate = { merge: boolean; reason?: string };
export type PrRow = {
  number: number; title: string; url: string; branch: string; headSha: string; additions: number; deletions: number;
  task: string | null; approved: boolean; checks: string; gate: Gate; project: string; repo: string;
};
type Repo = { project: string; repo?: string; base?: string; error?: string };
type Flow = { prs: PrRow[]; repos: Repo[]; enabled: boolean; error?: string; collisions?: CollisionMatrix };

const CHECK_LABEL = { success: "Checks green", pending: "Checks pending", failure: "Checks failing", none: "No checks" } satisfies Record<string, string>;

const onHashChange = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};
/** Every address but the PRs page is Home, the only other place that mounts this list. */
const hashHome = () => parseSelection(location.hash.replace(/^#/, "")).level !== "pull-requests";
/** The project the address names, or "" on Home and on a PRs page that names none. */
const hashProject = () => parseSelection(location.hash.replace(/^#/, "")).project;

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
  const [result, setResult] = useState("");
  const load = useCallback(async (): Promise<Flow> => {
    try {
      const response = await fetch("/api/pr-flow?" + (project ? new URLSearchParams({ project }) : "all=1"));
      const body = await response.json();
      return (response.ok ? body : { prs: [], repos: [], enabled: false, error: body.error || "Could not list PRs" });
    } catch (error) {
      return { prs: [], repos: [], enabled: false, error: (error as Error).message };
    }
  }, [project]);
  // A slow answer for the project just left must not replace the one on screen.
  useEffect(() => {
    let current = true;
    setFlow(null);
    setResult("");
    void load().then(next => { if (current) setFlow(next); });
    return () => { current = false; };
  }, [load]);

  async function approveAndLand(pr: PrRow, direct = false) {
    setBusy(true);
    setResult("");
    try {
      const body = await api("pr-land", { project: pr.project, number: pr.number, headSha: pr.headSha, ...(direct ? { direct: true } : {}) });
      setResult(`#${pr.number}: ${body.status}. ${body.detail}`);
    } catch (error) {
      setResult((error as Error).message);
    } finally {
      setBusy(false);
      const next = await load();
      if (hashProject() === project) setFlow(next);
    }
  }

  // Home names the list and links to it; only a PR the operator can land now keeps its card there.
  const heading = <h2 className="text-sm font-medium text-muted-foreground">
    <a href="#level=pull-requests" data-home-prs={flow?.prs.length} className="flex min-h-9 items-center gap-1 rounded-md hover:text-foreground max-md:min-h-11">
      Pull requests{flow && (flow.error ? " · could not list" : ` · ${flow.prs.length} open`)}<ChevronRight aria-hidden className="size-3.5"/>
    </a>
  </h2>;
  if (!flow && home) return <section aria-label="PR flow">{heading}</section>;
  if (!flow) return <section aria-label="PR flow" className="space-y-2"><p role="status" className="text-sm">Loading PRs…</p></section>;
  const shown = home ? flow.prs.filter(pr => pr.gate.merge || (pr.approved && pr.checks === "success")) : flow.prs;
  const numbers = flow.prs.map(pr => pr.number);
  const failed = flow.repos.filter(repo => repo.error), empty = emptyText(flow.repos);
  return <section aria-label="PR flow" className="space-y-3">
    {home && heading}
    {!home && flow.error && <p role="alert" className="text-sm break-words">{flow.error}</p>}
    {!home && flow.prs.length === 0 && empty && !flow.error && <p className="text-sm">{empty}</p>}
    {!home && flow.collisions && <PrCollisionMatrix numbers={numbers} matrix={flow.collisions} />}
    {shown.length > 0 && <ul className="space-y-3">{shown.map(pr =>
      <li key={pr.repo + pr.number} className="space-y-1 rounded-md border p-3">
        {flow.repos.length > 1 && <div className="text-sm text-muted-foreground break-all">{pr.repo}</div>}
        <a href={pr.url} className="font-medium break-words underline">#{pr.number} {pr.title}</a>
        <div className="text-sm break-all">{pr.branch}</div>
        <div className="text-sm break-words">
          <span>{pr.task ? `Task ${pr.task}` : "No linked task"}</span> · <span>{pr.approved ? "Approved" : "Not approved"}</span> · <span>{CHECK_LABEL[pr.checks as keyof typeof CHECK_LABEL] ?? pr.checks}</span>
        </div>
        <div className="text-sm"><Counts added={pr.additions} removed={pr.deletions}/></div>
        <Diff project={pr.project} number={pr.number} url={pr.url} />
        <Button type="button" variant="outline" className="min-h-11" disabled={!pr.gate.merge || busy} onClick={() => void approveAndLand(pr)}>Approve and land</Button>
        {/* With auto-merge off the button above is dead; a direct merge is the way to land it now. The server still
            refuses unless the head is approved and its checks are green. */}
        {!pr.gate.merge && <Button type="button" variant="secondary" className="min-h-11" disabled={busy}
          onClick={() => void approveAndLand(pr, true)}>Merge now</Button>}
        {!pr.gate.merge && <p className="text-sm break-words">Cannot auto-merge: {pr.gate.reason}</p>}
      </li>)}</ul>}
    {!home && failed.length > 0 && <details className="text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center">{failed.length === 1 ? `PRs not listed for ${failed[0].project}` : `PRs not listed for ${failed.length} projects`}</summary>
      <ul className="space-y-1">{failed.map(repo => <li key={repo.project} className="break-words">{repo.project}: {repo.error}</li>)}</ul>
    </details>}
    <p role="status" className="text-sm break-words">{result}</p>
  </section>;
}

/** The read-only diff of one PR, loaded when opened. A file over the server's fold limit arrives without its lines. */
function Diff({ project, number, url }: { project: string; number: number; url: string }) {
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
    {error && <p role="alert" className="break-words">{error}</p>}
    {files && files.length === 0 && <p>No changed files.</p>}
    {files && files.length > 0 && <DiffReview files={files} url={url + "/files"}/>}
  </details>;
}
