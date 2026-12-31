"use client";
// A project's own menu: the entries its tab row does not show. The desktop switcher and the phone's Projects page both render it.
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@ui-sdk/react/menu";
import { cn } from "@/lib/utils";
import { inactiveThreads, type Agent, type Thread } from "@/lib/thread-groups";
import { projectViewCounts } from "@/lib/selection";
import { projectEntries } from "@/lib/project-menu";
import { ITEM, LABEL, MENU as MENU_CLASS, SEP } from "./menu-classes";
import { ArchiveInactiveDialog } from "./thread-dialogs";

export type ProjectMenuEntry = { id: string; label: string; count?: number; disabled?: boolean; nav?: Record<string, unknown>; run?: string; path?: string; destructive?: boolean };
export type ProjectMenuInput = {
  data: { threads?: Thread[]; agents?: Agent[]; tasks?: { tasks?: Parameters<typeof inactiveThreads>[3] }; patterns?: unknown[]; autoProjects?: string[] };
  current: string; now: number; disabled: boolean; navigate: (next: Record<string, unknown>) => void;
  projectAction: (path: string, name: string) => void; openInfo?: (project: string) => void; archiveThreads?: (ids: string[]) => void;
};

/** The entries for the current project and what running one does; Archive inactive asks first through the dialog the host renders. */
export function useProjectMenu({ data, current, now, disabled, navigate, projectAction, openInfo, archiveThreads }: ProjectMenuInput) {
  const [archiving, setArchiving] = useState<string[]>([]);
  const inactive = current ? inactiveThreads(data.threads, data.agents, now, data.tasks?.tasks) : [];
  const entries: ProjectMenuEntry[] = current ? projectEntries({ project: current, teams: projectViewCounts(data).patterns, inactive: inactive.length, managed: !data.autoProjects?.includes(current) }) : [];
  const run = (entry: ProjectMenuEntry) => {
    if (entry.nav) return navigate(entry.nav);
    if (entry.run === "archive") return setArchiving(inactive.map(thread => thread.id));
    if (entry.run === "info") return openInfo?.(current);
    if (entry.path) projectAction(entry.path, current);
  };
  const dialog = archiveThreads && current ? <ArchiveInactiveDialog ids={archiving} close={() => setArchiving([])} archive={archiveThreads}/> : null;
  return { entries, run, disabled, dialog };
}

export type MenuState = ReturnType<typeof useProjectMenu>;

/** The desktop switcher's project section: the entries in one group, the project actions in a submenu. */
export function ProjectMenuItems({ menu, project }: { menu: MenuState; project: string }) {
  const plain = menu.entries.filter(entry => !entry.path);
  const actions = menu.entries.filter(entry => entry.path);
  const item = (entry: ProjectMenuEntry) => <MenuItem key={entry.id} className={ITEM} disabled={menu.disabled || entry.disabled} onSelect={() => menu.run(entry)}>
    <span className="flex-1">{entry.label}</span>{entry.count !== undefined && entry.count > 0 && <span className="text-xs text-muted-foreground tabular-nums">{entry.count}</span>}
  </MenuItem>;
  return <>
    <MenuSeparator className={SEP}/>
    <MenuGroup>
      <MenuGroupLabel className={LABEL}>{project}</MenuGroupLabel>
      {plain.map(item)}
      {actions.length > 0 && <MenuSub>
        <MenuSubTrigger className={ITEM}><span className="flex-1">Project actions</span><ChevronRight aria-hidden className="size-3.5"/></MenuSubTrigger>
        <MenuSubContent className={MENU_CLASS}>{actions.map(entry => <MenuItem key={entry.id} className={cn(ITEM, entry.destructive && "text-destructive")} onSelect={() => menu.run(entry)}>{entry.label}</MenuItem>)}</MenuSubContent>
      </MenuSub>}
    </MenuGroup>
  </>;
}

/** The phone's project section on the Projects page: plain buttons, each 44 px tall. */
export function ProjectEntryList({ menu, project }: { menu: MenuState; project: string }) {
  const row = "flex min-h-11 w-full items-center gap-2 rounded-[10px] px-3 text-left text-sm hover:bg-accent focus-visible:-outline-offset-2 disabled:opacity-50";
  return <section aria-label={"This project: " + project} className="flex flex-col pt-2">
    <h2 className="px-3 pb-0.5 text-xs text-muted-foreground">This project</h2>
    <ul>{menu.entries.map(entry => <li key={entry.id}>
      <button type="button" disabled={menu.disabled || entry.disabled} onClick={() => menu.run(entry)} className={cn(row, entry.destructive && "text-destructive")}>
        <span className="flex-1">{entry.label}</span>{entry.count !== undefined && entry.count > 0 && <span className="text-xs text-muted-foreground tabular-nums">{entry.count}</span>}
      </button>
    </li>)}</ul>
  </section>;
}

