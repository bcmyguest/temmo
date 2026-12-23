"use client";
// Plan usage per harness account and window, and the warning Home shows before a limit card would open.
import { Meter, MeterIndicator, MeterLabel, MeterTrack } from "@ui-sdk/react/meter";
import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { usageView } from "@/lib/usage-view";

type Bar = { id: string; title: string; percent: number; fill: number; reset: string; stale: string; unreadable: string; unverified: string; warn: boolean };
type AccountUsage = { warnPercent: number; harnesses: { harness: string; windows: { key: string; name: string; limit: string; percent: number | null; unreadable: boolean; resetsAt: number | null; at: number }[] }[] };
type Props = { usage?: AccountUsage; now: number };

const detail = ({ reset, stale, unreadable, unverified }: Bar) => [reset, stale, unreadable, unverified].filter(Boolean).join(" · ");

export function UsageWarning({ usage, now }: Props) {
  const bars = usageView(usage, now).bars.filter(bar => bar.warn);
  if (!bars.length) return null;
  return <section aria-label="Plan usage warning" data-usage-warning className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
    <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive"/>
    <div className="min-w-0">{bars.map(bar => <p key={bar.id}><span className="font-medium">{bar.title} limit: {bar.percent}% used</span> · {detail(bar)}</p>)}</div>
  </section>;
}

export function PlanUsage({ usage, now }: Props) {
  const { bars, unreadable, ended, silent } = usageView(usage, now);
  if (!bars.length && !unreadable.length && !ended.length && !silent.length) return null;
  return <section aria-label="Plan usage" className="flex flex-col gap-3">
    <h2 className="text-sm font-medium">Plan usage</h2>
    {bars.map(bar => <Meter key={bar.id} value={bar.fill} getValueLabel={() => `${bar.percent}% used, ${detail(bar)}`} className="flex flex-col gap-1 text-sm">
      <span className="flex items-baseline justify-between gap-2"><MeterLabel className="min-w-0 truncate">{bar.title}</MeterLabel><span aria-hidden className="shrink-0 tabular-nums">{bar.percent}% used</span></span>
      <MeterTrack className="relative h-1.5 overflow-hidden rounded-full bg-muted">
        <MeterIndicator className={cn("h-full rounded-full", bar.warn ? "bg-destructive" : "bg-muted-foreground")}/>
      </MeterTrack>
      <span aria-hidden className="text-xs text-muted-foreground">{detail(bar)}</span>
    </Meter>)}
    {bars.length > 0 && <p className="text-xs text-muted-foreground">Latest report from any session on this host. Accounts on one harness share a bar.</p>}
    {unreadable.length > 0 && <p className="text-xs text-muted-foreground">Latest report unreadable: {unreadable.join(", ")}</p>}
    {ended.length > 0 && <p className="text-xs text-muted-foreground">No report for the current window: {ended.join(", ")}</p>}
    {silent.length > 0 && <p className="text-xs text-muted-foreground">No usage reported: {silent.join(", ")}</p>}
  </section>;
}
