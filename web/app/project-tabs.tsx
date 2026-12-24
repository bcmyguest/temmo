"use client";
// The phone's three views of one project, as tabs under its name (docs/phone-ui.md "Levels").
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";

const TABS = [["threads", "Threads"], ["tasks", "Tasks"], ["pull-requests", "PRs"]];

/** Whether a level is one of a project's tabs. */
export const isProjectTab = (level: string) => TABS.some(([id]) => id === level);

export function ProjectTabs({ project, level, tasks, navigate }: { project: string; level: string; tasks: number; navigate: (next: Record<string, unknown>) => void }) {
  return <div className="fleet-tabs project-tabs shrink-0 px-2 pt-3">
    <Tabs value={level} onValueChange={(next: unknown) => navigate({ project, level: next })}>
      <TabsList aria-label={"Views of " + project}>
        {TABS.map(([id, label]) => <TabsTab key={id} value={id}>{label}{id === "tasks" && tasks > 0 && <span className="ml-1.5 tabular-nums">{tasks}<span className="sr-only"> not done</span></span>}</TabsTab>)}
      </TabsList>
    </Tabs>
  </div>;
}
