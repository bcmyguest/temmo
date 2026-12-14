import { useState } from "react";
import { Button } from "@/components/ui/button";

/** One line per review a bulk land would take, as the confirm names them. */
export function landPreviewLines(preview = []) {
  return preview.map(item => `${item.project}/${item.id}`);
}

// The confirm holds its own open state, so LandReviews itself calls no hook.
function LandConfirm({ lines, disabled, running, onLand }) {
  const [confirming, setConfirming] = useState(false);
  const count = lines.length;
  if (!confirming) return <Button type="button" variant="outline" disabled={disabled || running}
    onClick={() => setConfirming(true)}>
    {running ? "Opening PRs…" : "Open PRs for green reviews"}
  </Button>;
  return <div role="alertdialog" aria-label="Confirm landing" className="space-y-2 rounded-xl border p-3 text-sm">
    <p>{count === 0 ? "No green reviews to open PRs for." : `Open ${count} ${count === 1 ? "PR" : "PRs"} for green reviews: ${lines.join(", ")}.`}</p>
    <div className="flex flex-wrap gap-2">
      {count > 0 && <Button type="button" disabled={disabled || running} onClick={() => { setConfirming(false); onLand(); }}>
        Open {count} {count === 1 ? "PR" : "PRs"}
      </Button>}
      <Button type="button" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
    </div>
  </div>;
}

export function LandReviews({ landing, preview = [], disabled, onLand }) {
  if (!landing) return null;
  const { running, receipts, error } = landing;
  return <section aria-label="Review landing" className="space-y-2">
    <LandConfirm lines={landPreviewLines(preview)} disabled={disabled} running={running} onLand={onLand}/>
    <div role="status" className="text-sm break-words">
      {error && <p>{error}</p>}
      {receipts.length > 0 && <ul className="list-disc space-y-1 pl-5">{receipts.map(item =>
        <li key={item.project + "/" + item.id}>
          {item.project}/{item.id} · {item.opened ? "PR opened" : item.landed ? "Landed" : "Failed"} · {item.detail}
        </li>)}</ul>}
      {!running && landing.finished && receipts.length === 0 && !error && <p>No reviews with a merge-when-green answer.</p>}
    </div>
  </section>;
}
