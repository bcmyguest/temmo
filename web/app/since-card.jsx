"use client";
import { useState } from "react";
import { Check, ChevronRight, GitPullRequest, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sinceTime } from "@/lib/since-time";
import { cn } from "@/lib/utils";
import { peerOf } from "./chat-shared";

// Home's "Since <time>" card (docs/phone-ui.md): the server builds the rows (web/server/since.ts) from stored data
// only; Mark seen posts home-seen, and the next snapshot rows only what came after the new time. Times name the day
// once the moment is not today (web/lib/since-time.js); a merged PR row with a URL opens the PR in a new tab.
// The card owns its handlers: a failed row without a thread opens its session, a threaded or task row opens there,
// and "N more" lists the folded rows in place ("Show fewer" folds them again).
const KINDS = { merged: ["Merged", Check], pr: ["PR ready", GitPullRequest], failed: ["Failed", TriangleAlert] };
const time = at => sinceTime(at, Date.now());
const ROW_CLASS = "flex min-h-11 w-full items-center gap-2.5 rounded-md px-1 text-left text-sm hover:bg-accent";

export function SinceCard({ since, openSession, navigate, action }) {
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  if (!since.rows.length) return null;
  const shown = expanded ? [...since.rows, ...(since.folded || [])] : since.rows;
  async function seen() {
    setBusy(true);
    try { await action("home-seen", {}, "Marked seen"); } finally { setBusy(false); }
  }
  const openRow = row => row.kind === "failed" && !row.thread ? openSession({ project: row.project, harness: peerOf(row.session), session: row.session })
    : row.thread ? navigate({ project: row.project, level: "thread", thread: row.thread })
    : navigate({ project: row.project, level: "tasks", task: row.id });
  return <section data-since aria-labelledby="since-heading" className="rounded-xl bg-card shadow-surface p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="since-heading" className="text-sm font-medium">Since {time(since.at)}</h2>
      <Button size="sm" variant="outline" disabled={busy} onClick={seen}>Mark seen</Button>
    </div>
    <ul className="mt-2 divide-y">
      {shown.map(row => {
        const [word, Icon] = KINDS[row.kind] || [row.kind, Check];
        const label = word + " " + row.title + ", " + row.project + ", " + time(row.at);
        const body = <>
          <Icon aria-hidden className={cn("size-4 shrink-0", row.kind === "failed" ? "text-destructive" : "text-live")}/>
          <span className="min-w-0 flex-1">
            <span className="text-muted-foreground">{word} </span><span className="font-medium">{row.title}</span>
            <span className="block text-xs text-muted-foreground">{row.project} · {time(row.at)}</span>
          </span>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
        </>;
        return <li key={row.url || row.kind + "/" + row.project + "/" + (row.id || row.session)}>
          {row.url
            ? <a href={row.url} target="_blank" rel="noreferrer" aria-label={label} className={ROW_CLASS}>{body}</a>
            : <button type="button" onClick={() => openRow(row)} aria-label={label} className={ROW_CLASS}>{body}</button>}
        </li>;
      })}
      {since.more > 0 && <li>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className={cn(ROW_CLASS, "justify-between text-muted-foreground")}>
          <span>{expanded ? "Show fewer" : since.more + " more"}</span><ChevronRight aria-hidden className={cn("size-4 shrink-0 transition-transform", expanded && "rotate-90")}/>
        </button>
        {expanded && since.cut > 0 && <div className="px-1 pt-1 text-xs text-muted-foreground">
          <p>Showing {shown.length} of {since.rows.length + since.more} rows. {since.cut} oldest not listed:</p>
          <ul className="mt-1 flex flex-col gap-1">
            {since.cutKinds?.pr > 0 && <li><button type="button" onClick={() => navigate({ level: "inbox" })} className="min-h-11 text-left underline">{since.cutKinds.pr} ready to review, in Decisions</button></li>}
            {since.cutKinds?.failed > 0 && <li>{since.cutKinds.failed} failed sessions</li>}
            {since.cutKinds?.merged > 0 && <li>{since.cutKinds.merged} merged builds</li>}
          </ul>
        </div>}
      </li>}
    </ul>
  </section>;
}
