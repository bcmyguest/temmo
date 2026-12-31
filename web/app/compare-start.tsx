"use client";
// The composer's "Add another agent": the same task for up to three agents, each in its own sandbox and branch (docs/threads.md "Compare attempts").
import { useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_ATTEMPTS, nextAgent, usageNote } from "@/lib/compare";
import { LoginNotice, useMissingLogin } from "./login-notice";

export type Choice = { harness: string; model?: string };
type Extra = Choice & { id: number };
type Asked = { ok: true; thread: string } | { ok: false; error: string; noSandbox?: string };
export type CompareStart = {
  on: boolean; count: number; extras: Extra[]; reason: string; usage: string;
  add: () => void; change: (id: number, choice: Choice) => void; remove: (id: number) => void;
  start: (prompt: string, base: string, noSandbox: boolean) => Promise<{ status: "started"; thread: string } | { status: "failed"; detail: string } | null>;
};

async function post(body: unknown): Promise<Asked> {
  try {
    const response = await fetch("/api/compare", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, thread: answer.comparison.thread } : { ok: false, error: answer.error || "HTTP " + response.status, noSandbox: answer.noSandbox };
  } catch {
    return { ok: false, error: "the UI server did not answer" };
  }
}

/** The extra agents of one start. `allowed` is false inside a thread and outside a git repo, where attempts have no branch of their own. */
export function useCompareStart({ project, lead, startable, noSandbox, allowed }: {
  project: string; lead: Choice; startable: string[]; noSandbox: Record<string, string>; allowed: boolean;
}): CompareStart {
  const [extras, setExtras] = useState<Extra[]>([]);
  // The server's own reason, for a sandbox the snapshot did not know was missing.
  const [refused, setRefused] = useState("");
  const on = allowed && extras.length > 0;
  const missing = [lead, ...extras].map(item => noSandbox[item.harness]).find(Boolean);
  const agents = [lead, ...extras].map(({ harness, model }) => ({ harness, ...(model ? { model } : {}) }));
  return {
    on, extras: on ? extras : [], count: on ? agents.length : 1, reason: on ? missing || refused : "", usage: usageNote(agents.map(item => item.harness)),
    add: () => setExtras(now => (now.length + 1 >= MAX_ATTEMPTS ? now
      : [...now, { id: Math.max(0, ...now.map(item => item.id)) + 1, ...nextAgent([lead, ...now], startable) }])),
    change: (id, choice) => setExtras(now => now.map(item => (item.id === id ? { id, ...choice } : item))),
    remove: id => { setRefused(""); setExtras(now => now.filter(item => item.id !== id)); },
    start: async (prompt, base, hostYes) => {
      const answer = await post({ op: "start", project, prompt, agents, base, ...(hostYes ? { noSandbox: true } : {}) });
      if (answer.ok) return { status: "started", thread: answer.thread };
      if (!answer.noSandbox) return { status: "failed", detail: answer.error };
      setRefused(answer.noSandbox);
      return null;
    },
  };
}

/** One row per extra agent, the button that adds one where that is `offered`, and what the start will use. `end` closes the last row: on a phone, the start buttons. */
export function CompareAgents({ compare, offered, disabled, onHost, end, picker }: { compare: CompareStart; offered: boolean; disabled: boolean; onHost: boolean; end: ReactNode; picker: (choice: Choice, set: (choice: Choice) => void) => ReactNode }) {
  if (!offered && !end) return null;
  const note = compare.on && <p className="min-w-0 px-1.5 py-1 text-xs text-muted-foreground">
    {compare.count} agents get the same task, each {onHost ? "in its own worktree on this machine" : "in its own sandbox"} and on its own branch. When you compare them, one more agent reviews the results. {compare.usage}</p>;
  return <div className="flex flex-col gap-1 px-0.5 pt-1">
    {compare.on && <ul aria-label="Other agents" className="flex flex-col gap-1 border-t pt-1">
      {compare.extras.map((extra, index) => <li key={extra.id} aria-label={"Agent " + (index + 2)} className="flex min-w-0 items-center gap-1">
        {picker(extra, next => compare.change(extra.id, next))}
        <Button type="button" variant="ghost" size="icon" aria-label={"Remove agent " + (index + 2)} title="Remove this agent" disabled={disabled} onClick={() => compare.remove(extra.id)} className="ml-auto size-8 shrink-0 max-sm:size-11"><X/></Button>
      </li>)}
    </ul>}
    {end && note}
    <div className="flex min-w-0 flex-wrap items-center gap-x-2">
      {offered && compare.count < MAX_ATTEMPTS && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={compare.add} className="min-h-11 px-1.5 text-muted-foreground sm:min-h-8"><Plus/>Add another agent</Button>}
      {end || note}
    </div>
  </div>;
}

/** The missing logins of the extra agents; the composer shows the first agent's own. */
export function CompareLogins({ project, compare, lead, again }: { project: string; compare: CompareStart; lead: string; again: unknown }) {
  const others = [...new Set(compare.extras.map(extra => extra.harness))].filter(harness => harness !== lead);
  return others.map(harness => <OtherLogin key={harness} project={project} harness={harness} again={again}/>);
}

function OtherLogin({ project, harness, again }: { project: string; harness: string; again: unknown }) {
  const login = useMissingLogin(project, harness, "", again);
  return login && <LoginNotice login={login} next="then start the agents."/>;
}
