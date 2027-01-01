"use client";
// The phone's Projects page: a search over every project, grouped by what needs the operator (docs/phone-ui.md "Levels").
import { useState } from "react";
import { Check, Plus, Search } from "lucide-react";
import { Input } from "@ui-sdk/react/input";
import { cn } from "@/lib/utils";
import { heldNote } from "@/lib/factory-state";
import { FactoryButton } from "./factory-control";
import { FirstProject } from "./first-project";
import { projectGroups, projectNames, projectRows, projectSummary } from "@/lib/project-rows";
import { recentProjects } from "@/lib/recent-projects";
import { CountBadge, type Project } from "./project-row";
import type { SidebarProps } from "./thread-sidebar";

const ROW = "flex min-h-13 w-full items-center gap-2 rounded-lg px-3 py-1 text-left hover:bg-accent focus-visible:-outline-offset-2";

export function ProjectsPage({ data, current, ready, disabled, navigate, openRepo }: Pick<SidebarProps, "data" | "ready" | "disabled" | "navigate" | "openRepo"> & { current?: string }) {
  const [query, setQuery] = useState("");
  // Read once, so a project opened from here does not move while the page slides away.
  const [recent] = useState(recentProjects.read);
  const rows = projectRows(data.projects, data.projectCounts, data.projectQuiet);
  const groups: Record<"waiting" | "opened" | "others", Project[]> = projectGroups(rows, recent, query);
  const names = projectNames(rows, Object.fromEntries(data.projects.map(project => [project.id, project.folder])));
  // A search shows one list under its count, so a short phone with its keyboard open still fits three results.
  const found = [...groups.waiting, ...groups.opened, ...groups.others];
  const lists: [string, string, Project[]][] = query.trim() ? [["found", `${found.length} of ${rows.length} projects`, found]]
    : [["waiting", "Waiting on you", groups.waiting], ["opened", "Opened recently", groups.opened], ["others", "Other projects, A to Z", groups.others]];
  return <div className="flex min-h-0 flex-1 flex-col pt-2">
    <div className="relative mx-3 mb-1 shrink-0">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground"/>
      <Input type="search" aria-label="Find a project" placeholder="Find a project" enterKeyHint="search" autoComplete="off" autoCapitalize="none" spellCheck={false} value={query} onChange={event => setQuery(event.target.value)}
        className="h-11 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-base placeholder:text-muted-foreground"/>
    </div>
    <p role="status" className="sr-only">{query.trim() ? `${found.length} of ${rows.length} projects` : ""}</p>
    <div data-projects className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2 pb-3">
      {lists.map(([id, label, list]) => (id === "found" || list.length > 0) && <section key={id} aria-label={label} data-project-group={id}>
        <h2 className={cn("px-3", id === "found" ? "pt-2 text-sm text-muted-foreground" : "pb-1 pt-4 text-lg font-bold")}>{label}</h2>
        <ul>{list.map(row => {
          const summary = [projectSummary(row), heldNote(data.factories?.[row.id])].filter(Boolean).join(" · ");
          const factory = data.factories?.[row.id];
          return <li key={row.id} className="flex min-w-0 items-center gap-1">
            <button type="button" data-project-row={row.id} aria-current={row.id === current ? "true" : undefined} onClick={() => navigate({ project: row.id, level: "threads" })}
              className={cn(ROW, "min-w-0 flex-1", row.id === current && "picked")}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base font-semibold leading-5 wrap-anywhere">{names.get(row.id)}</span>
                {summary && <span className="text-xs text-muted-foreground">{summary}</span>}
              </span>
              {row.waiting > 0 && <><CountBadge count={row.waiting}/><span className="sr-only">{row.waiting} waiting on you</span></>}
              {row.id === current && <Check aria-hidden className="size-4 shrink-0"/>}
            </button>
            {factory && !data.hosted && <FactoryButton project={row.id} factory={factory} open={project => navigate({ project, level: "factory" })}/>}
          </li>;
        })}</ul>
      </section>)}
      {!ready && !rows.length && <p role="status" className="px-3 py-4 text-sm text-muted-foreground">Loading projects…</p>}
      {ready && !rows.length && !data.hosted && <div className="px-1 py-3"><FirstProject startable={data.startable}/></div>}
      {openRepo && <button type="button" onClick={openRepo} disabled={disabled} className={cn(ROW, "mt-1 text-sm disabled:opacity-50")}>
        <Plus aria-hidden className="size-4 text-muted-foreground"/>Open a repo
      </button>}
    </div>
  </div>;
}
