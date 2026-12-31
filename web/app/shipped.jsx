"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";

// The server decides which builds are unseen (web/server/shipped.ts); Mark all seen posts the check-in per project.
export function Shipped({ items, open, markSeen }) {
  const [busy, setBusy] = useState(false);
  if (!items.length) return null;

  async function checkIn() {
    setBusy(true);
    try { await Promise.all([...new Set(items.map(item => item.project))].map(project => markSeen?.(project))); } finally { setBusy(false); }
  }

  return <section aria-labelledby="shipped-heading" className="min-w-0">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="shipped-heading" className="text-lg font-bold">Shipped since last check · {items.length}</h2>
      <Button size="sm" variant="outline" disabled={busy} onClick={checkIn}>Mark all seen</Button>
    </div>
    <ul className="mt-2 divide-y border-y">
      {items.map(item => <li key={item.project + "/" + item.id + "/" + item.commit}>
        <button type="button" onClick={() => open(item)} className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 rounded-md py-3 text-left text-sm hover:bg-accent">
          <span className="min-w-0 break-words">{item.title}</span>
          <span className="text-xs text-muted-foreground">{item.project} · <span className="font-mono">{item.commit.slice(0, 8)}</span></span>
        </button>
      </li>)}
    </ul>
  </section>;
}
