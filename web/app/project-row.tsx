"use client";
// The phone's row of projects above the bottom bar and the project's pages: one tap switches and keeps the open tab (docs/phone-ui.md "Levels").
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { keepRow, projectRows, rowOrder } from "@/lib/project-rows";
import { recentProjects } from "@/lib/recent-projects";
import { views } from "@/lib/view-memory";
import { projectTab } from "./project-tabs";
import type { SidebarProps } from "./thread-sidebar";

/** One project as `projectRows` gives it. */
export type Project = { id: string; waiting: number };

const ORDER = "project row";
const CHIP = "flex h-11 min-w-12 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] border border-input px-3 text-sm focus-visible:-outline-offset-2 active:bg-sidebar-accent aria-[current=true]:border-foreground aria-[current=true]:bg-foreground aria-[current=true]:font-semibold aria-[current=true]:text-background";

/** A count in a filled circle; the control around it says what it counts. */
export function CountBadge({ count, className }: { count: number; className?: string }) {
  return <span aria-hidden className={cn("min-w-4 rounded-full bg-primary px-1 text-center text-[0.6875rem] font-medium leading-4 tabular-nums text-primary-foreground", className)}>{count}</span>;
}

/** The row's order, sorted again only when Home opens, so no project moves under the thumb. */
function useOrder({ data, selected, ready }: SidebarProps, project: string): Project[] {
  const [order, setOrder] = useState<string[] | undefined>(() => views.get(ORDER));
  const home = selected.level === "home";
  const rows: Project[] = projectRows(data.projects, data.projectCounts, data.projectQuiet);
  const known = Boolean(order);
  useEffect(() => {
    if (!ready || (known && !home)) return;
    const next = rowOrder(rows, recentProjects.read());
    // Counts that change later wait for the next Home.
    views.set(ORDER, next);
    setOrder(next);
  }, [home, ready]);
  return keepRow(order || [], rows, project).flatMap((id: string) => rows.find(row => row.id === id) ?? []);
}

export function ProjectRow({ sidebar, project, more }: { sidebar: SidebarProps; project: string; more: () => void }) {
  const { selected, navigate } = sidebar;
  const rows = useOrder(sidebar, project);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [project, rows.length]);
  if (sidebar.data.projects.length < 2) return null;
  const open = (id: string) => navigate({ project: id, level: project && projectTab(selected.level) ? selected.level : "threads" });
  const chip = (id: string, name: ReactNode, current: boolean, pick: () => void, label?: string) =>
    <button key={id} type="button" data-project-chip={id} aria-current={current ? "true" : undefined} aria-label={label} onClick={pick} className={CHIP}>{name}</button>;
  return <nav aria-label="Switch project" className="flex h-14 shrink-0 items-center shadow-[0_-1px_0_var(--sidebar-border)]">
    <div ref={list} className="flex min-w-0 flex-1 scroll-pl-2 scroll-pr-7 gap-1.5 overflow-x-auto pl-2 pr-7 [scrollbar-width:none] mask-[linear-gradient(90deg,#000_calc(100%-28px),transparent)]">
      {chip("", "All", !project, () => navigate({ level: "home" }), "All projects")}
      {rows.map(row => chip(row.id, <>
        <span className="max-w-22 truncate min-[360px]:max-w-33">{row.id}</span>
        {row.waiting > 0 && <CountBadge count={row.waiting} className={cn(row.id === project && "bg-background text-foreground")}/>}
      </>, row.id === project, () => open(row.id), row.id + (row.waiting > 0 ? `, ${row.waiting} waiting on you` : "")))}
    </div>
    <button type="button" onClick={more} aria-label="More projects" className="ml-1 mr-1.5 flex h-11 shrink-0 items-center gap-1 rounded-[10px] px-2.5 text-sm font-medium active:bg-sidebar-accent">
      More<ChevronRight aria-hidden className="size-4 max-[359px]:hidden"/>
    </button>
  </nav>;
}
