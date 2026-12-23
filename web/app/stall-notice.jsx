import { ArrowRightLeft, RefreshCw, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { STATE_LABELS } from "@/lib/session-state";

/** Why a session is offline and what recovers it; `name` leads the text where the page is not that session's own. */
export function StallNotice({ agent, name = "", busy, restart, switchModel, check }) {
  const size = "min-h-11 sm:min-h-8";
  return <div role="status" data-stalled={agent.id} className="mx-auto mt-2 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
    <span className="min-w-0 flex-1 basis-60 break-words">{name && <strong className="font-medium">{name} · </strong>}{STATE_LABELS.failed} · {agent.offlineReason}. Messages wait until it restarts.</span>
    <span className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" className={size} disabled={busy} onClick={restart}><RotateCw/>Restart</Button>
      {agent.moveFrom && <Button size="sm" variant="outline" className={size} data-switch={agent.id} disabled={busy} onClick={switchModel}><ArrowRightLeft/>Switch model</Button>}
      {agent.runnerStatus === "running" && <Button size="sm" variant="outline" className={size} disabled={busy} onClick={check}><RefreshCw/>Check again</Button>}
    </span>
  </div>;
}
