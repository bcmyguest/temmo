"use client";
// The Try it tab: each attempt's own open dev server preview (docs/previews.md). Temmo starts no server for it.
import { Button } from "@/components/ui/button";
import type { AttemptView } from "@/lib/compare";
import { HarnessMark } from "./agent-mark";
import type { Preview } from "./previews";

export type AttemptPreview = Preview & { session: string };
type Tried = { attempt: AttemptView; preview: AttemptPreview };

/** The newest open preview of every compared attempt, or none when one of them has no preview. */
export function triedOf(attempts: AttemptView[], previews: AttemptPreview[] = []): Tried[] {
  const tried = attempts.flatMap(attempt => {
    const preview = previews.find(item => item.session === attempt.session && item.status === "open");
    return preview ? [{ attempt, preview }] : [];
  });
  return attempts.length > 1 && tried.length === attempts.length ? tried : [];
}

export function CompareTry({ tried }: { tried: Tried[] }) {
  return <ul className="flex flex-col gap-2">{tried.map(({ attempt, preview }) => <li key={attempt.n} data-try={attempt.n} className="flex items-center gap-3 rounded-xl border bg-card p-3">
    <div className="min-w-0 flex-1 wrap-anywhere">
      <h2 className="flex items-center gap-1.5 text-sm font-semibold"><HarnessMark peer={attempt.harness}/>{attempt.name}</h2>
      <p className="text-sm text-muted-foreground">{preview.reason}</p>
    </div>
    <Button className="shrink-0 max-md:min-h-11" asChild><a href={`/api/preview/${preview.id}`} target="_blank" rel="noopener noreferrer" aria-label={"Open " + attempt.name}>Open</a></Button>
  </li>)}</ul>;
}
