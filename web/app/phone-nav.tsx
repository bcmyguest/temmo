"use client";
// The phone's bottom bar: the same five tabs on every screen that shows it, so none moves under the thumb. Hidden from md up, where the sidebar holds them.
import type { ReactNode } from "react";
import { GitPullRequest, Inbox, ListTodo, PanelLeft, Settings2 } from "lucide-react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { cn } from "@/lib/utils";
import { ITEM, LABEL, MENU, SidebarMenu, sidebarProject, type SidebarProps } from "./thread-sidebar";

const TAB = "relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 active:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground";
const MENU_TAB = TAB + " data-open:bg-sidebar-accent data-open:text-foreground";

function Tab({ label, name, icon, current, onClick, title, children }: { label: string; name?: string; icon: ReactNode; current: boolean; onClick: () => void; title?: string; children?: ReactNode }) {
  return <button type="button" data-phone-tab={label} aria-label={name} aria-current={current ? "page" : undefined} onClick={onClick} title={title} className={TAB}>
    <span className="relative">{icon}{children}</span>
    <span>{label}</span>
  </button>;
}

/** The Tasks tab where no project is picked: it asks which project's board to open. */
function TasksChooser({ sidebar, current }: { sidebar: SidebarProps; current: boolean }) {
  const { data, navigate, ready } = sidebar;
  return <Menu presentation="auto">
    <MenuTrigger data-phone-tab="Tasks" aria-current={current ? "page" : undefined} className={MENU_TAB}>
      <ListTodo aria-hidden className="size-5"/><span>Tasks</span>
    </MenuTrigger>
    <MenuContent side="top" align="center" className={cn(MENU, "max-h-(--available-height) overflow-y-auto")}>
      <MenuGroup>
        <MenuGroupLabel className={LABEL}>Tasks in</MenuGroupLabel>
        {data.projects.map(({ id }) => <MenuItem key={id} className={ITEM} onSelect={() => navigate({ project: id, level: "tasks" })}><span className="min-w-0 flex-1 break-all">{id}</span></MenuItem>)}
        {!data.projects.length && <MenuItem disabled className={ITEM}>{ready ? "No projects yet" : "Loading projects…"}</MenuItem>}
      </MenuGroup>
    </MenuContent>
  </Menu>;
}

export function PhoneNav({ sidebar, threadsOpen, openThreads, waiting }: {
  sidebar: SidebarProps; threadsOpen: boolean; openThreads: () => void; waiting: boolean;
}) {
  const { selected, navigate, decisions } = sidebar;
  const project = sidebarProject(sidebar.data, selected);
  const on = (level: string) => !threadsOpen && selected.level === level;
  return <nav aria-label="Sections" className="flex shrink-0 gap-1 bg-sidebar px-1 pb-[env(safe-area-inset-bottom)] text-sidebar-foreground shadow-[0_-1px_0_var(--sidebar-border)] md:hidden">
    <Tab label="Threads" current={threadsOpen} onClick={openThreads} title={waiting ? "Waiting on you" : undefined} icon={<PanelLeft aria-hidden className="size-5"/>}>
      {waiting && <span aria-hidden className="absolute -right-1 -top-0.5 size-2 rounded-full bg-primary"/>}
    </Tab>
    <Tab label="Decisions" name={decisions > 0 ? `Decisions, ${decisions} waiting on you` : undefined} current={on("inbox")} onClick={() => navigate({ level: "inbox" })} icon={<Inbox aria-hidden className="size-5"/>}>
      {decisions > 0 && <span aria-hidden className="absolute -right-3 -top-1.5 min-w-4 rounded-full bg-primary px-1 text-center text-[0.6875rem] font-medium leading-4 tabular-nums text-primary-foreground">
        {decisions}
      </span>}
    </Tab>
    {project ? <Tab label="Tasks" current={on("tasks")} onClick={() => navigate({ project, level: "tasks" })} icon={<ListTodo aria-hidden className="size-5"/>}/>
      : <TasksChooser sidebar={sidebar} current={on("tasks")}/>}
    <Tab label="PRs" current={on("pull-requests")} onClick={() => navigate({ project, level: "pull-requests" })} icon={<GitPullRequest aria-hidden className="size-5"/>}/>
    <SidebarMenu {...sidebar} placement={{ trigger: MENU_TAB, dot: "absolute right-[calc(50%-0.9rem)] top-2.5", side: "top", align: "end", children: <><Settings2 aria-hidden className="size-5"/><span>Menu</span></> }}/>
  </nav>;
}
