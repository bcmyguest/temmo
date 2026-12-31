"use client";
// The project's own checks on each attempt's commit: the result per attempt, each command's output, and the form that sets the commands.
import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { checksActive, olderChecks, type AttemptChecks, type AttemptView, type AttemptWork, type CheckResult, type CheckRun, type ChecksView } from "@/lib/compare";
import { count, type CompareRow } from "./compare-table";
import { ask } from "./setting-switch";

const POLL_MS = 3_000;
const WORD: Record<CheckResult, string> = { passed: "Passed", failed: "Failed", "timed-out": "Timed out", "could-not-run": "Could not run" };
const RESULTS = ["failed", "timed-out", "could-not-run", "passed"] as const;

export type Checks = { view: ChecksView | null; error: string; busy: boolean; act: (body: { commands?: string[]; again?: boolean }) => Promise<boolean> };

/** The thread's checks: opening asks the server to run what has no result yet, then reads while any still runs. `changed` tells the cards when they start and end. */
export function useChecks(project: string, thread: string, enabled: boolean, changed: () => void): Checks {
  const [view, setView] = useState<ChecksView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const act = useCallback(async (body: { commands?: string[]; again?: boolean }) => {
    setBusy(true);
    const answer = await ask<{ checks: ChecksView }>("/api/compare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "checks", project, thread, ...body }) });
    if (answer.ok) setView(answer.body.checks);
    setError(answer.ok ? "" : answer.error);
    setBusy(false);
    return answer.ok;
  }, [project, thread]);
  useEffect(() => { if (enabled) void act({}); }, [enabled, act]);
  const active = Boolean(view && checksActive(view.attempts));
  useEffect(() => { if (enabled) changed(); }, [enabled, active, changed]);
  useEffect(() => {
    if (!enabled || !active) return;
    const timer = setInterval(() => void ask<{ checks: ChecksView }>("/api/compare?" + new URLSearchParams({ project, thread, part: "checks" })).then(answer => {
      if (answer.ok) setView(answer.body.checks);
      setError(answer.ok ? "" : answer.error);
    }), POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, active, project, thread]);
  return { view, error, busy, act };
}

function Result({ result, children }: { result: CheckResult; children: string }) {
  return result === "passed" ? <span className="flex items-start gap-1.5"><Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-added"/>{children}</span>
    : <span className="flex items-start gap-1.5 text-destructive"><X aria-hidden="true" className="mt-0.5 size-4 shrink-0"/>{children}</span>;
}

/** One attempt's checks in a cell: where they are, or how many ended which way. */
function Summary({ checks, work }: { checks?: AttemptChecks; work?: AttemptWork }) {
  if (!checks) return <span className="text-muted-foreground">Not run yet</span>;
  const { state, runs, commands, reason } = checks;
  if (state === "queued") return <span className="text-muted-foreground">Waiting for its turn</span>;
  if (state === "waiting") return <span className="text-muted-foreground">Waiting for a free sandbox</span>;
  if (state === "running") return <span className="text-muted-foreground">Running {Math.min(runs.length + 1, commands.length)} of {commands.length}</span>;
  const counts = RESULTS.map(result => [result, runs.filter(run => run.result === result).length] as const).filter(([, n]) => n);
  const touched = [work?.testFiles ? count(work.testFiles, "test file") : "", ...(work?.checkFiles ?? [])].filter(Boolean);
  return <>
    {reason && <Result result="could-not-run">{"Could not run: " + reason}</Result>}
    {!reason && counts.length === 1 && counts[0][0] === "passed" && <Result result="passed">All passed</Result>}
    {(reason || counts.length > 1 || counts[0]?.[0] !== "passed") && counts.map(([result, n]) => <Result key={result} result={result}>{`${n} ${WORD[result].toLowerCase()}`}</Result>)}
    {touched.length > 0 && <span className="mt-1 block text-xs text-muted-foreground">It changed {touched.join(", ")}</span>}
  </>;
}

function RunCell({ run, open, toggle }: { run?: CheckRun; open: boolean; toggle: () => void }) {
  if (!run) return <span className="text-muted-foreground">No result</span>;
  return <>
    <Result result={run.result}>{WORD[run.result]}</Result>
    <button type="button" aria-expanded={open} onClick={toggle} className="min-h-11 cursor-pointer rounded-md text-xs font-medium text-foreground underline underline-offset-4 hover:no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8">{open ? "Hide output" : "Output"}</button>
  </>;
}

const outputOf = ({ code, reason, output }: CheckRun) => [reason, code === null ? "" : "Exit code " + code, output || "It printed nothing"].filter(Boolean).join("\n\n");

/** The table rows of the checks: the summary, then one row per command once they are opened. */
export function useCheckRows({ view }: Checks): CompareRow[] {
  const [each, setEach] = useState(false);
  const [open, setOpen] = useState("");
  if (!view?.commands.length) return [];
  const byN = new Map(view.attempts.map(checks => [checks.n, checks]));
  const old = view.attempts.some(checks => olderChecks(checks, view.commands));
  const names = [...new Set(view.attempts.flatMap(checks => checks.commands))];
  const total = view.attempts[0]?.commands.length ?? view.commands.length;
  const rows: CompareRow[] = [{
    id: "checks", label: total === 1 ? "The same check, in a new sandbox each" : `The same ${total} checks, in a new sandbox each`,
    note: old ? ". These results are from an older list of commands." : undefined,
    cell: ({ attempt, work }) => <Summary checks={byN.get(attempt.n)} work={work}/>,
    under: <button type="button" aria-expanded={each} onClick={() => setEach(!each)} className="min-h-11 cursor-pointer rounded-md text-xs font-medium text-foreground underline underline-offset-4 hover:no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8">{each ? "Hide each check" : "Show each check"}</button>,
  }];
  if (each) for (const command of names) {
    const runOf = (attempt: AttemptView) => byN.get(attempt.n)?.runs.find(run => run.command === command);
    const [, shownFor] = open.startsWith(command + "\n") ? open.split("\n") : [];
    rows.push({
      id: "check " + command, label: command, mono: true,
      cell: ({ attempt }) => { const key = command + "\n" + attempt.n; return <RunCell run={runOf(attempt)} open={open === key} toggle={() => setOpen(open === key ? "" : key)}/>; },
      underOf: ({ attempt }) => { const run = String(attempt.n) === shownFor ? runOf(attempt) : undefined; return run && <pre tabIndex={0} aria-label={`Output of ${command}, ${attempt.name}`} className="max-h-72 overflow-auto rounded-md border bg-background p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring">{outputOf(run)}</pre>; },
    });
  }
  return rows;
}

/** Under the table: the form while no checks are set or the operator changes them, else the two actions. */
export function ChecksBar({ checks }: { checks: Checks }) {
  const { view, error, busy, act } = checks;
  const [editing, setEditing] = useState(false);
  if (!view) return error ? <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">Could not load the checks: {error} <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => void act({})}>Try again</Button></p>
    : <p role="status" className="text-sm text-muted-foreground">Loading the checks…</p>;
  if (!view.commands.length || editing) return <ChecksForm key={String(editing)} checks={checks} close={editing ? () => setEditing(false) : undefined}/>;
  const active = checksActive(view.attempts);
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy || active} onClick={() => void act({ again: true })}>{active ? "Checks are running" : busy ? "Starting…" : "Run the checks again"}</Button>
    <Button type="button" size="sm" variant="ghost" className="max-sm:min-h-11" onClick={() => setEditing(true)}>Change the checks</Button>
    {error && <p role="alert" className="text-sm text-destructive">Checks: {error}</p>}
  </div>;
}

function ChecksForm({ checks: { view, error, busy, act }, close }: { checks: Checks; close?: () => void }) {
  const set = view?.commands ?? [];
  const [text, setText] = useState(() => (set.length ? set : view?.suggested ?? []).join("\n"));
  const save = async () => { if (await act({ commands: text.split("\n"), again: true })) close?.(); };
  return <form aria-label="Checks" className="flex flex-col gap-2 py-2" onSubmit={event => { event.preventDefault(); void save(); }}>
    <h2 className="text-lg font-bold">{set.length ? "Change the checks" : "No checks set up"}</h2>
    <label className="flex flex-col gap-1.5 text-sm text-muted-foreground">
      <span>Commands that check this project, one per line. Temmo runs them in this order on each agent&apos;s commit, in a new sandbox without your logins. Start with the one that installs what the others need.</span>
      <Textarea value={text} rows={3} spellCheck={false} autoCapitalize="off" disabled={busy} placeholder="npm ci" onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setText(event.target.value)} className="font-mono text-foreground"/>
    </label>
    {!set.length && Boolean(view?.suggested.length) && <p className="text-xs text-muted-foreground">Filled in from the package&apos;s own scripts. Nothing runs until you save.</p>}
    {error && <p role="alert" className="text-sm text-destructive">Not saved: {error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" size="sm" className="max-sm:min-h-11" disabled={busy || !(text.trim() || set.length)}>{busy ? "Saving…" : set.length && !text.trim() ? "Remove the checks" : "Save and run"}</Button>
      {close && <Button type="button" size="sm" variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={close}>Cancel</Button>}
    </div>
  </form>;
}
