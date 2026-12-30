"use client";
import { useState } from "react";
import { Check, ChevronRight, GitPullRequest, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Home's "Since <time>" card (docs/phone-ui.md): the server builds the rows (web/server/since.ts) from stored data
// only; Mark seen posts home-seen, and the next snapshot rows only what came after the new time.
const KINDS = { merged: ["Merged", Check], pr: ["PR ready", GitPullRequest], failed: ["Failed", TriangleAlert] };
const time = at => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export function SinceCard({ since, open, more, markSeen }) {
  const [busy, setBusy] = useState(false);
  if (!since.rows.length) return null;
  async function seen() {
    setBusy(true);
    try { await markSeen(); } finally { setBusy(false); }
  }
  return <section data-since aria-labelledby="since-heading" className="rounded-xl bg-card shadow-surface p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="since-heading" className="text-sm font-medium">Since {time(since.at)}</h2>
      <Button size="sm" variant="outline" disabled={busy} onClick={seen}>Mark seen</Button>
    </div>
    <ul className="mt-2 divide-y">
      {since.rows.map(row => {
        const [word, Icon] = KINDS[row.kind] || [row.kind, Check];
        return <li key={row.kind + "/" + row.project + "/" + (row.id || row.session)}>
          <button type="button" onClick={() => open(row)} aria-label={word + " " + row.title + ", " + row.project + ", " + time(row.at)}
            className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-1 text-left text-sm hover:bg-accent">
            <Icon aria-hidden className={cn("size-4 shrink-0", row.kind === "failed" ? "text-destructive" : "text-live")}/>
            <span className="min-w-0 flex-1">
              <span className="text-muted-foreground">{word} </span><span className="font-medium">{row.title}</span>
              <span className="block text-xs text-muted-foreground">{row.project} · {time(row.at)}</span>
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
          </button>
        </li>;
      })}
      {since.more > 0 && <li>
        <button type="button" onClick={more} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-1 text-left text-sm text-muted-foreground hover:bg-accent">
          <span>{since.more} more</span><ChevronRight aria-hidden className="size-4 shrink-0"/>
        </button>
      </li>}
    </ul>
  </section>;
}
