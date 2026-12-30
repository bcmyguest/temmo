import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ask } from "./setting-switch";

export type LimitPlanAgent = { id: string; limitPlan?: { at: number; clock: string } };

/** The open wait-for-reset plan above the composer: when the session continues by itself, and Cancel. */
export function LimitPlanNotice({ agent, project }: { agent?: LimitPlanAgent | false; project: string }) {
  const [cancelled, setCancelled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  if (!agent || cancelled || !agent.limitPlan) return null;
  const plan = agent.limitPlan;
  const cancel = async () => {
    setBusy(true);
    const answer = await ask<{ removed?: string[] }>("/api/limit-plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, target: agent.id }) });
    setBusy(false);
    // The cancel answers here alone; no broadcast reaches other views of the plan, so the strip hides optimistically.
    if (!answer.ok) return setFailed(`Not cancelled: ${answer.error}`);
    setCancelled(true);
  };
  return <section aria-label="Continues by itself" data-limit-plan={agent.id} className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
    <div className="min-w-0 flex-1 basis-60 break-words">
      <p>Continues at {plan.clock}.</p>
      {failed && <p role="status" className="text-muted-foreground">{failed}</p>}
    </div>
    <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" aria-label="Cancel the continuation" disabled={busy} onClick={cancel}>Cancel</Button>
  </section>;
}
