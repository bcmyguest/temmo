"use client";
// The Try it tab: each attempt's own dev server preview (docs/previews.md), one running at a time and a switch between them. Temmo starts no server for it.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AttemptView } from "@/lib/compare";
import { PREVIEW_SWITCHED } from "../lib/a2ui";
import { HarnessMark } from "./agent-mark";
import type { Preview } from "./previews";
import { ask } from "./setting-switch";

export type AttemptPreview = Preview & { session: string };
type Tried = { attempt: AttemptView; preview: AttemptPreview };

/** The newest preview of every compared attempt, each running or closed only by a switch to another; none when one of them has no such preview. */
export function triedOf(attempts: AttemptView[], previews: AttemptPreview[] = []): Tried[] {
  const tried = attempts.flatMap(attempt => {
    const preview = previews.find(item => item.session === attempt.session);
    return preview && (preview.status === "open" || (attempt.open && preview.why === PREVIEW_SWITCHED)) ? [{ attempt, preview }] : [];
  });
  return attempts.length > 1 && tried.length === attempts.length ? tried : [];
}

export function CompareTry({ tried }: { tried: Tried[] }) {
  // The preview being switched to, then the server's answer until the page's own state is as new.
  const [wanted, setWanted] = useState("");
  const [answered, setAnswered] = useState<AttemptPreview | null>(null);
  const [failed, setFailed] = useState<{ id: string; error: string } | null>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const started = answered?.openedAt ?? 0;
  const fresh = answered && tried.every(({ preview }) => (preview.openedAt ?? 0) < started) ? answered.id : "";
  const runs = ({ id, status }: AttemptPreview) => !wanted && (fresh ? id === fresh : status === "open");
  // The pressed button became a link, so the keyboard goes on from there.
  useEffect(() => { if (answered && document.activeElement === document.body) link.current?.focus(); }, [answered]);
  const change = async (id: string) => {
    if (wanted) return;
    setWanted(id);
    setFailed(null);
    const result = await ask<{ preview: AttemptPreview }>(`/api/preview/${id}`, { method: "POST" });
    setWanted("");
    if (result.ok) setAnswered(result.body.preview);
    else setFailed({ id, error: result.error });
  };
  return <>
    <p className="text-sm text-muted-foreground">One preview runs at a time. A switch closes the running one, so close its browser tab first.</p>
    <ul className="flex flex-col divide-y border-y">{tried.map(({ attempt, preview }) => <li key={attempt.n} data-try={attempt.n} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <h2 className="flex items-center gap-1.5 text-base font-semibold"><HarnessMark peer={attempt.harness}/>{attempt.name}</h2>
        <p className="text-sm text-muted-foreground">{preview.reason}</p>
      </div>
      {runs(preview)
        ? <Button className="shrink-0 max-md:min-h-11" asChild><a ref={link} href={`/api/preview/${preview.id}`} target="_blank" rel="noopener noreferrer" aria-label={"Open " + attempt.name}>Open</a></Button>
        : <Button type="button" variant="outline" className="shrink-0 max-md:min-h-11 aria-disabled:opacity-50" aria-disabled={Boolean(wanted)} aria-label={(wanted === preview.id ? "Switching to " : "Switch to ") + attempt.name} onClick={() => void change(preview.id)}>{wanted === preview.id ? "Switching…" : "Switch to this"}</Button>}
      {failed?.id === preview.id && <p role="alert" className="w-full text-sm text-destructive wrap-anywhere">Not switched: {failed.error}</p>}
    </li>)}</ul>
  </>;
}
