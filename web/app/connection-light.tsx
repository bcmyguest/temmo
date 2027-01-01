"use client";
// The connection's light at the top edge, over the page and outside its flow, and what the page says when it has nothing saved to show.
import { useEffect, useRef, useState } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Connection } from "@/lib/connection";
import { cn } from "@/lib/utils";
import { Problem } from "./problem";

const SAID = { off: "", yellow: "Reconnecting", red: "No connection", green: "Connected again" };
// Red is also longer and yellow also pulses, so the colour is not the only sign.
const LOOK = { off: "", yellow: "w-6 bg-amber-500 motion-safe:animate-pulse dark:bg-amber-300", red: "w-12 bg-destructive", green: "w-6 bg-live" };

const SLOW_MS = 5_000;

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const span = (ms: number) => ms < 60_000 ? Math.max(1, Math.round(ms / 1000)) + "\u00a0s" : ms < 3600_000 ? Math.round(ms / 60_000) + "\u00a0min" : Math.round(ms / 3600_000) + "\u00a0h";

/** What happens and since when, then how old the page is. */
export function connectionLine({ light, since, reason }: Connection, freshAt: number, now: number) {
  const what = light === "yellow" ? `Reconnecting since ${clock(since)}.`
    : reason ? `Refused since ${clock(since)} (${reason}).` : `No connection since ${clock(since)}, still trying.`;
  return what + (freshAt ? ` This page is ${span(now - freshAt)} old.` : "");
}

export function ConnectionLight({ connection, freshAt, now, retry }: { connection: Connection; freshAt: number; now: number; retry: () => void }) {
  const { light } = connection;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const shown = light === "yellow" || light === "red";
  useEffect(() => { if (!shown) setOpen(false); }, [shown]);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", away); };
  }, [open]);
  const pill = <span aria-hidden data-connection={light} className={cn("absolute left-1/2 top-0.5 h-1 -translate-x-1/2 rounded-full", LOOK[light])}/>;
  return <div ref={box} className="pointer-events-none fixed inset-x-0 top-[env(safe-area-inset-top)] z-40">
    <span role="status" className="sr-only">{SAID[light]}</span>
    {light === "green" && pill}
    {shown && <button type="button" aria-label={SAID[light] + ". Details"} aria-expanded={open} onClick={() => setOpen(!open)}
      className="pointer-events-auto absolute left-1/2 top-0 size-11 -translate-x-1/2 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">{pill}</button>}
    {shown && open && <div className="pointer-events-auto absolute left-1/2 top-12 flex w-[min(26rem,calc(100vw-1.5rem))] -translate-x-1/2 items-center gap-2 rounded-xl border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg">
      <p className="min-w-0 flex-1">{connectionLine(connection, freshAt, now)}</p>
      <Button size="sm" variant="outline" className="max-md:min-h-11" onClick={retry}><RotateCw/>Retry</Button>
    </div>}
  </div>;
}

/** Whether the page has nothing to show because the connection failed; a first answer that is only slow is still loading. */
export const isBlank = (ready: boolean, { light, unanswered }: Connection) => !ready && (light === "red" || light === "yellow" && !unanswered);

/** What a loading line adds once it has stood for 5 s. */
export function Slow() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSlow(true), SLOW_MS); return () => clearTimeout(timer); }, []);
  return slow ? <span role="status"> This is taking longer than usual.</span> : null;
}

/** An error of the page itself, or, with nothing saved to show, why the page is empty. */
export function PageProblem({ problem, ready, connection, retry }: { problem: string; ready: boolean; connection: Connection; retry: () => void }) {
  const blank = isBlank(ready, connection);
  if (!problem && !blank) return null;
  const again = <Button size="sm" variant="outline" className="" onClick={retry}><RotateCw/>Retry</Button>;
  return <div className="mx-auto mt-2 w-full max-w-3xl">
    {problem ? <Problem text={problem}>{again}</Problem>
      : connection.light === "red" ? <Problem text={connection.reason ? `The connection was refused (${connection.reason}), and nothing is saved to show here.` : "No connection, and nothing saved to show here. Still trying."}>{again}</Problem>
      : <p className="py-2 text-center text-sm text-muted-foreground">No connection yet, and nothing saved to show here. Trying again…</p>}
  </div>;
}
