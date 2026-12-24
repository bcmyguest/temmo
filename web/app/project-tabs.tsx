"use client";
// The phone's three views of one project, as tabs under its name (docs/phone-ui.md "Levels").
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";

const TABS = [["threads", "Threads"], ["tasks", "Tasks"], ["pull-requests", "PRs"]];

/** Whether a level is one of a project's tabs. */
export const isProjectTab = (level: string) => TABS.some(([id]) => id === level);

function Count({ id, tasks }: { id: string; tasks: number }) {
  return id === "tasks" && tasks > 0 ? <span className="ml-1.5 tabular-nums">{tasks}<span className="sr-only"> not done</span></span> : null;
}

/** Under a chat: the same three pages as plain buttons, with Threads, which holds every chat, marked. */
export function ProjectPages({ project, tasks, navigate }: { project: string; tasks: number; navigate: (next: Record<string, unknown>) => void }) {
  return <nav aria-label={"Pages of " + project} className="flex gap-1 px-1 shadow-[0_-1px_0_var(--sidebar-border)]">
    {TABS.map(([id, label]) => <button key={id} type="button" aria-current={id === "threads" ? "true" : undefined} onClick={() => navigate({ project, level: id })}
      className="flex h-11 min-w-0 flex-1 items-center justify-center rounded-md text-sm text-muted-foreground focus-visible:-outline-offset-2 active:bg-sidebar-accent aria-[current=true]:font-semibold aria-[current=true]:text-foreground">{label}<Count id={id} tasks={tasks}/></button>)}
  </nav>;
}

export function ProjectTabs({ project, level, tasks, navigate }: { project: string; level: string; tasks: number; navigate: (next: Record<string, unknown>) => void }) {
  return <div className="fleet-tabs project-tabs shrink-0 px-2 pt-3">
    <Tabs value={level} onValueChange={(next: unknown) => navigate({ project, level: next })}>
      <TabsList aria-label={"Views of " + project}>
        {TABS.map(([id, label]) => <TabsTab key={id} value={id}>{label}<Count id={id} tasks={tasks}/></TabsTab>)}
      </TabsList>
    </Tabs>
  </div>;
}
