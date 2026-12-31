"use client";
import { useSyncExternalStore } from "react";
import { ArrowUp, ListPlus } from "lucide-react";
import { Button } from "@/components/ui/button";

// Tailwind's `sm`.
const ONE_ROW = "(min-width: 640px)";
const SIZE = "size-11 shrink-0 rounded-md sm:size-8";

function subscribe(change: () => void) {
  const query = window.matchMedia(ONE_ROW);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

/** True where the start buttons share the pills' row; below it they end the box. A choice in code, because one CSS order cannot match the tab order in both. */
export function useOneRow(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(ONE_ROW).matches, () => true);
}

/** The new thread box's start buttons, at the right end of their row. `count` is the number of agents that start. */
export function StartButtons({ count, disabled, start }: { count: number; disabled: boolean; start: (options?: { another: boolean }) => void }) {
  return <div className="ml-auto flex shrink-0 items-center gap-1">
    {count === 1 && <Button type="button" variant="ghost" size="icon" aria-label="Start and add another" title="Start and add another (Ctrl or ⌘ + Enter)" disabled={disabled} onClick={() => start({ another: true })} className={SIZE}><ListPlus/></Button>}
    <Button type="button" size="icon" aria-label={count > 1 ? `Start ${count} agents` : "Start session"} disabled={disabled} onClick={() => start()} className="size-11 shrink-0 rounded-full sm:size-8"><ArrowUp/></Button>
  </div>;
}
