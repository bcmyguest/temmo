// The Switch model control on a live role member of a run: confirming moves the member to the chosen harness:model (failover).
import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Button } from "@/components/ui/button";

// Trigger, popup and item styles as the session toolbar's pickers draw them.
const CONTROL = "inline-flex h-11 items-center gap-1.5 rounded-lg border bg-background px-2.5 text-sm sm:h-8 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";
const POPUP = "z-50 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md";
const ITEM = "flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm outline-none sm:min-h-9 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:cursor-default data-disabled:opacity-60";

/** Picks a model from choices (harness:model, the current one already left out); the second press confirms the move. */
export function SwitchModel({ label, current, choices, disabled, onSwitch }: {
  label: string; current: string; choices: string[]; disabled?: boolean; onSwitch: (to: string) => void;
}) {
  const [picked, setPicked] = useState("");
  const [asking, setAsking] = useState(false);
  if (!choices.length) return null;
  const target = choices.includes(picked) ? picked : choices[0];
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label} runs {current}</span>
      <Select value={target} onValueChange={(next) => { if (next !== null) { setPicked(next); setAsking(false); } }}
        items={choices.map((choice) => ({ value: choice, label: choice }))} disabled={disabled}>
        <SelectTrigger aria-label={`Model for ${label}`} className={CONTROL}>
          <SelectValue />
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        </SelectTrigger>
        <SelectContent className={POPUP}>
          {choices.map((choice) => (
            <SelectItem key={choice} value={choice} label={choice} className={ITEM}>
              <span className="min-w-0 flex-1 truncate font-mono">{choice}</span>
              <SelectItemIndicator><Check aria-hidden="true" className="size-3.5 text-primary" /></SelectItemIndicator>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {asking ? (
        <span className="flex flex-wrap items-center gap-2">
          <span>Switch {label} to {target}? Its turn is not cut; the old session closes.</span>
          <Button type="button" size="sm" variant="destructive" className="shrink-0" disabled={disabled} onClick={() => { setAsking(false); onSwitch(target); }}>Switch</Button>
          <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={() => setAsking(false)}>Keep</Button>
        </span>
      ) : (
        <Button type="button" size="sm" variant="outline" className="shrink-0" disabled={disabled} onClick={() => setAsking(true)}>Switch model</Button>
      )}
    </div>
  );
}
