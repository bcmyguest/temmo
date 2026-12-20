"use client";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";

export type FleetView = "home" | "progress";

const LABELS: Array<[FleetView, string]> = [["home", "Agents"], ["progress", "Recent progress"]];

/**
 * Home's two views, as tabs. They are separate navigation levels (a deep link can open either), so the tab bar is a
 * controlled Tabs: the value is the current level and picking one navigates.
 *
 * The `fleet-tabs` class sits on a plain wrapper this file owns, not on the Tabs root: the SDK decides the element it
 * renders for each part, so styling keys on the wrapper and the SDK's own `role`/`aria-selected` attributes.
 */
export function FleetTabs({ view, navigate }: { view: FleetView; navigate: (next: { level: FleetView }) => void }) {
  return <div className="fleet-tabs">
    <Tabs value={view} onValueChange={(next: unknown) => navigate({ level: next as FleetView })}>
      <TabsList aria-label="Home views">
        {LABELS.map(([value, label]) => <TabsTab key={value} value={value}>{label}</TabsTab>)}
      </TabsList>
    </Tabs>
  </div>;
}
