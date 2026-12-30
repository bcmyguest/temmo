import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ask } from "./setting-switch";

export type LimitPlanAgent = { id: string; limitPlan?: { at: number; clock: string } };

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The strip's clock: the plan's bare clock when it fires on `now`'s day (the real clock unless a test fixes it), "Mon 14:01" when it fires on another day. */
export function stripClock(plan: { at: number; clock: string }, now: number = Date.now()): string {
  const at = new Date(plan.at);
  return at.toDateString() === new Date(now).toDateString() ? plan.clock : `${WEEKDAY[at.getDay()]} ${plan.clock}`;
}

/**
 * The notice shows a plan until that plan is cancelled: it remembers the cancelled plan's `at`, so cancelling hides
 * this plan alone and a later plan (a larger `at`) shows again.
 */
export function planShown(plan: { at: number } | null | undefined, cancelledAt: number): boolean {
  return plan ? plan.at > cancelledAt : false;
}

/** What the notice still remembers as cancelled: nothing once the plan is gone, so waiting again for the same reset shows again. */
export function cancelledStill(plan: { at: number } | null | undefined, cancelledAt: number): number {
  return plan ? cancelledAt : 0;
}

/** The open wait-for-reset plan above the composer: when the session continues by itself, and Cancel. `now` fixes what "today" is, for the tests. */
export function LimitPlanNotice({ agent, project, now }: { agent?: LimitPlanAgent | false; project: string; now?: number }) {
  const [cancelledAt, setCancelledAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  if (agent && cancelledStill(agent.limitPlan, cancelledAt) !== cancelledAt) setCancelledAt(0);
  if (!agent || !agent.limitPlan || !planShown(agent.limitPlan, cancelledAt)) return null;
  const plan = agent.limitPlan;
  const cancel = async () => {
    setBusy(true);
    const answer = await ask<{ removed?: string[] }>("/api/limit-plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, target: agent.id }) });
    setBusy(false);
    // The cancel answers here alone; no broadcast reaches other views of the plan, so the strip hides optimistically.
    if (!answer.ok) return setFailed(`Not cancelled: ${answer.error}`);
    setCancelledAt(plan.at);
  };
  return <section aria-label="Continues by itself" data-limit-plan={agent.id} className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
    <div className="min-w-0 flex-1 basis-60 break-words">
      <p>Continues at {stripClock(plan, now)}.</p>
      {failed && <p role="status" className="text-muted-foreground">{failed}</p>}
    </div>
    <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" aria-label="Cancel the continuation" disabled={busy} onClick={cancel}>Cancel</Button>
  </section>;
}
