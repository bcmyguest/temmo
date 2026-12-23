"use client";
// The panel beside a thread's chat: its diff (session-diff.tsx), its pull requests, the session's subagent activity, the project's tasks and raw tool calls.
// A side column from md up; a bottom sheet on a phone.
import type { ReactNode } from "react";
import { ExternalLink, GitPullRequest, X } from "lucide-react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import { cn } from "@/lib/utils";
import type { Thread } from "@/lib/thread-groups";
import type { NotesAgent } from "./diff-notes";
import { PrComments } from "./pr-comments";
import { DiffView, Empty } from "./session-diff";

export const PANEL_TABS = [["diff", "Diff"], ["pr", "PR"], ["subagents", "Activity"], ["tasks", "Tasks"], ["raw", "Raw"]] as const;
export type PanelTab = (typeof PANEL_TABS)[number][0];
const TAB = "inline-flex h-8 items-center rounded-sm px-2.5 text-sm text-muted-foreground hover:text-foreground data-selected:bg-accent data-selected:text-foreground max-md:h-11";
const PR_STATE = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" } satisfies Record<string, string>;

function PrView({ project, thread, session, sessionName }: { project: string; thread?: Thread; session?: string; sessionName?: string }) {
  if (!thread) return <Empty>This session belongs to no thread.</Empty>;
  if (!thread.prs?.length) return <Empty>No pull request is attached to this thread.</Empty>;
  const open = thread.prs.some(pr => pr.state === "open" || pr.state === "draft");
  return <><ul className="flex flex-col divide-y">
    {thread.prs.map(pr => <li key={pr.id || pr.number} className="flex min-w-0 items-center gap-3 px-3 py-2.5 text-sm">
      <GitPullRequest aria-hidden className={cn("size-4 shrink-0", pr.state === "open" ? "text-foreground" : "text-muted-foreground")}/>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">#{pr.number} · {PR_STATE[pr.state as keyof typeof PR_STATE] || pr.state}</span>
        {(pr.head || pr.base) && <span className="truncate font-mono text-xs text-muted-foreground" title={pr.head + " into " + pr.base}>{pr.head} → {pr.base}</span>}
      </span>
      {pr.url && <a href={pr.url} target="_blank" rel="noreferrer noopener" className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
        Open<ExternalLink aria-hidden className="size-3"/></a>}
    </li>)}
  </ul>
  {open && session && <div className="border-t"><PrComments key={thread.id + session} project={project} thread={thread.id} agent={{ name: sessionName || "the agent", session }}/></div>}</>;
}

type PanelProps = {
  tab: PanelTab; setTab: (tab: PanelTab) => void; close: () => void; project: string; thread?: Thread; activity?: ReactNode; raw?: ReactNode;
  tasks: ReactNode; tabs?: PanelTab[]; diffRevision?: string; session?: string; agent?: NotesAgent; notice?: ReactNode;
};

function PanelBody({ tab, setTab, close, project, thread, activity, raw, tasks, tabs, diffRevision, session, agent, notice }: PanelProps) {
  return <Tabs value={tab} onValueChange={(next: unknown) => setTab(next as PanelTab)} className="flex h-full min-h-0 flex-col">
    <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
      <TabsList aria-label="Panel" className="flex flex-1 items-center gap-0.5">
        {PANEL_TABS.filter(([id]) => !tabs || tabs.includes(id)).map(([id, label]) => <TabsTab key={id} value={id} className={TAB}>{label}</TabsTab>)}
      </TabsList>
      <button type="button" aria-label="Close panel" onClick={close}
        className="grid size-8 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-11"><X aria-hidden className="size-4"/></button>
    </div>
    {notice}
    <TabsPanel value="diff" className="min-h-0 flex-1 overflow-y-auto">{tab === "diff" && <DiffView project={project} thread={thread} revision={diffRevision} session={session} agent={agent}/>}</TabsPanel>
    <TabsPanel value="pr" className="min-h-0 flex-1 overflow-y-auto">{tab === "pr" && <PrView project={project} thread={thread} session={session} sessionName={agent?.name}/>}</TabsPanel>
    <TabsPanel value="subagents" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">{tab === "subagents" && activity}</TabsPanel>
    <TabsPanel value="tasks" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">{tab === "tasks" && tasks}</TabsPanel>
    <TabsPanel value="raw" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">{tab === "raw" && raw}</TabsPanel>
  </Tabs>;
}

/** The panel as a right column (wide) or a bottom sheet (phone); `wide` comes from the console's media query. */
export function SessionPanel({ wide, ...props }: PanelProps & { wide: boolean }) {
  if (wide) return <aside aria-label="Thread panel" className="relative z-10 flex w-[min(34rem,40vw)] shrink-0 flex-col bg-card shadow-raised">
    <PanelBody {...props}/>
  </aside>;
  return <Drawer open onOpenChange={(open: boolean) => { if (!open) props.close(); }}>
    <DrawerBackdrop className="bg-black/30"/>
    <DrawerContent className="flex h-[85dvh] w-full flex-col rounded-t-3xl bg-card shadow-raised">
      <DrawerTitle className="sr-only">Thread panel</DrawerTitle>
      <div aria-hidden className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/30"/>
      <PanelBody {...props}/>
    </DrawerContent>
  </Drawer>;
}
