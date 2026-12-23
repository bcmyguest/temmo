"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { parseSelection } from "@/lib/selection.js";
import { api } from "./chat-api";
import { PrCollisionMatrix, type CollisionMatrix } from "./pr-collision-matrix";

export type Gate = { merge: boolean; reason?: string };
export type PrRow = {
  number: number; title: string; url: string; branch: string; headSha: string; additions: number; deletions: number;
  task: string | null; approved: boolean; checks: string; gate: Gate; project: string; repo: string;
};
type Repo = { project: string; repo?: string; base?: string; error?: string };
type DiffFile = { path: string; added: number; removed: number; folded: boolean; patch?: string };
type Flow = { prs: PrRow[]; repos: Repo[]; enabled: boolean; error?: string; collisions?: CollisionMatrix };

const CHECK_LABEL = { success: "Checks green", pending: "Checks pending", failure: "Checks failing", none: "No checks" } satisfies Record<string, string>;

const onHashChange = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};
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

  if (!flow) return <section aria-label="PR flow" className="space-y-2"><p role="status" className="text-sm">Loading PRs…</p></section>;
  const numbers = flow.prs.map(pr => pr.number);
  const failed = flow.repos.filter(repo => repo.error), empty = emptyText(flow.repos);
  return <section aria-label="PR flow" className="space-y-3">
    {flow.error && <p role="alert" className="text-sm break-words">{flow.error}</p>}
    {flow.prs.length === 0 && empty && !flow.error && <p className="text-sm">{empty}</p>}
    {flow.collisions && <PrCollisionMatrix numbers={numbers} matrix={flow.collisions} />}
    {flow.prs.length > 0 && <ul className="space-y-3">{flow.prs.map(pr =>
      <li key={pr.repo + pr.number} className="space-y-1 rounded-md border p-3">
        {flow.repos.length > 1 && <div className="text-sm text-muted-foreground break-all">{pr.repo}</div>}
        <a href={pr.url} className="font-medium break-words underline">#{pr.number} {pr.title}</a>
        <div className="text-sm break-all">{pr.branch}</div>
        <div className="text-sm break-words">
          <span>{pr.task ? `Task ${pr.task}` : "No linked task"}</span> · <span>{pr.approved ? "Approved" : "Not approved"}</span> · <span>{CHECK_LABEL[pr.checks as keyof typeof CHECK_LABEL] ?? pr.checks}</span>
        </div>
        <div className="text-sm"><span>+{pr.additions}</span> <span>-{pr.deletions}</span></div>
        <Diff project={pr.project} number={pr.number} />
        <Button type="button" variant="outline" className="min-h-11" disabled={!pr.gate.merge || busy} onClick={() => void approveAndLand(pr)}>Approve and land</Button>
        {/* With auto-merge off the button above is dead; a direct merge is the way to land it now. The server still
            refuses unless the head is approved and its checks are green. */}
        {!pr.gate.merge && <Button type="button" variant="secondary" className="min-h-11" disabled={busy}
          onClick={() => void approveAndLand(pr, true)}>Merge now</Button>}
        {!pr.gate.merge && <p className="text-sm break-words">Cannot auto-merge: {pr.gate.reason}</p>}
      </li>)}</ul>}
    {failed.length > 0 && <details className="text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center">{failed.length === 1 ? `PRs not listed for ${failed[0].project}` : `PRs not listed for ${failed.length} projects`}</summary>
      <ul className="space-y-1">{failed.map(repo => <li key={repo.project} className="break-words">{repo.project}: {repo.error}</li>)}</ul>
    </details>}
    <p role="status" className="text-sm break-words">{result}</p>
  </section>;
}

/** The read-only diff of one PR, loaded when opened. Files over the server's fold limit show their counts only. */
function Diff({ project, number }: { project: string; number: number }) {
  const [files, setFiles] = useState<DiffFile[] | null>(null);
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
  return <details onToggle={(event) => void open(event)} className="text-sm">
    <summary className="cursor-pointer min-h-11 flex items-center">Diff</summary>
    {error && <p role="alert" className="break-words">{error}</p>}
    {files && files.length === 0 && <p>No changed files.</p>}
    {files?.map(file => <details key={file.path} className="border-t py-1">
      <summary className="cursor-pointer break-all">{file.path} <span>+{file.added}</span> <span>-{file.removed}</span></summary>
      {file.folded
        ? <p className="text-muted-foreground">Large file: its lines are folded.</p>
        : <pre className="overflow-x-auto whitespace-pre text-xs">{(file.patch ?? "").split("\n").map((line, index) =>
            <div key={index} className={line.startsWith("+") ? "text-emerald-600" : line.startsWith("-") ? "text-red-600" : undefined}>{line}</div>)}</pre>}
    </details>)}
  </details>;
}
