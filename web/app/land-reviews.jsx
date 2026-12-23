import { Button } from "@/components/ui/button";

/** Opens the PRs of approved reviews. Draws nothing with none to open and no run to report. */
export function LandReviews({ landing, openable, disabled, onLand }) {
  if (!landing) return null;
  const { running, receipts, error } = landing;
  const nothing = openable === 0 && !running;
  if (nothing && !receipts.length && !error) return null;
  return <section aria-label="Review landing" className="space-y-2">
    {!nothing && <Button type="button" variant="outline" disabled={disabled || running}
      onClick={onLand}>
      {/* Plain words: the operator reads this on a phone and "green reviews" named nothing they could act on. */}
      {running ? "Opening PRs…" : "Open PRs for approved reviews" + (openable ? ` (${openable})` : "")}
    </Button>}
    <div role="status" className="text-sm break-words">
      {error && <p>{error}</p>}
      {receipts.length > 0 && <ul className="list-disc space-y-1 pl-5">{receipts.map(item =>
        <li key={item.project + "/" + item.id}>
          {item.project}/{item.id} · {item.opened ? "PR opened" : item.landed ? "Landed" : "Failed"} · {item.detail}
        </li>)}</ul>}
    </div>
  </section>;
}
