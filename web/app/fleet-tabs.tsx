"use client";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";

// A tab cell, matching the session panel's tabs so the two bars read as one vocabulary.
const TAB = "min-h-9 cursor-pointer rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-selected:bg-card data-selected:text-foreground data-selected:shadow-surface max-md:min-h-11";

export type FleetView = "home" | "progress";

/**
 * Home's two views, as tabs. They are separate navigation levels (a deep link can open either), so the tab bar is a
 * controlled Tabs: the value is the current level and picking one navigates. Without this the only way to reach Recent
 * progress was a sidebar menu item, so nothing showed the two views were siblings (operator, 2026-12-20).
 *
 * The SDK ships the parts unstyled, so the list and each tab carry the app's own segmented treatment: one row of
 * equal-width cells on a muted ground, the selected cell on the card colour.
 */
export function FleetTabs({ view, navigate }: { view: FleetView; navigate: (next: { level: FleetView }) => void }) {
  return <Tabs value={view} onValueChange={(next: unknown) => navigate({ level: next as FleetView })}>
    <TabsList aria-label="Home views" className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
      <TabsTab value="home" className={TAB}>Agents</TabsTab>
      <TabsTab value="progress" className={TAB}>Recent progress</TabsTab>
    </TabsList>
  </Tabs>;
}
