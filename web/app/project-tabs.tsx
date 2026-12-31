"use client";
// A project's menu: the same three pages in one order and one place on each of its screens, chats included; only the mark moves (docs/phone-ui.md "Levels").
import { cn } from "@/lib/utils";

const TABS = [["threads", "Threads"], ["tasks", "Tasks"], ["pull-requests", "PRs"]];
// The phone's pages: the Factory page leads, the sidebar's menu does not show it.
const PAGES = [["factory", "Factory"], ...TABS];
const CHATS = ["project", "thread"];
// The clear border holds the fill 3px inside the row, so the button itself stays 44px tall.
const PAGE = "flex min-w-0 flex-1 items-center justify-center rounded-lg text-sm max-md:border-y-3 max-md:border-transparent max-md:bg-clip-padding text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 active:bg-sidebar-accent aria-[current]:picked";

type Pages = { project: string; selected: { level: string; session?: string }; tasks: number; navigate: (next: Record<string, unknown>) => void };

/** The name of a level that is one of a project's pages, else "". */
export const projectTab = (level: string) => PAGES.find(([id]) => id === level)?.[1] || "";

/** The phone's menu, above the bottom bar. A chat marks Threads, which lists every chat. */
export function ProjectPages({ project, selected: { level, session }, tasks, navigate }: Pages) {
  const chat = CHATS.includes(level) || (level === "session" && Boolean(session));
  const mark = (id: string) => id === level ? "page" : chat && id === "threads" ? "true" : undefined;
  return <nav aria-label={"Pages of " + project} className="flex gap-1 px-1 shadow-[0_-1px_0_var(--sidebar-border)]">
    {PAGES.map(([id, label]) => <button key={id} type="button" aria-current={mark(id)} onClick={() => navigate({ project, level: id })} className={cn(PAGE, "h-11")}>
      {label}{id === "tasks" && tasks > 0 && <span className="ml-1.5 tabular-nums">{tasks}<span className="sr-only"> not done</span></span>}
    </button>)}
  </nav>;
}

/** The sidebar's menu: its thread list is always in view, so the project chat takes the place of Threads. The strip below counts the tasks. */
export function SidebarPages({ project, selected: { level }, navigate }: Omit<Pages, "tasks">) {
  return <nav aria-label={"Pages of " + project} className="flex gap-1 px-2 pb-2">
    {[["project", "Chat"], ...TABS.slice(1)].map(([id, label]) => <button key={id} type="button" aria-label={id === "project" ? "Project chat" : undefined} aria-current={id === level ? "page" : undefined}
      onClick={() => navigate({ project, level: id })} className={cn(PAGE, "h-9 not-aria-[current]:hover:bg-sidebar-accent")}>{label}</button>)}
  </nav>;
}
