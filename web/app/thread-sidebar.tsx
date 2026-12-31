"use client";
// The left column: wordmark, project switcher, the project's threads grouped by what they need, and Settings.
// Rendered beside the chat on a desktop; a phone shows only its threads, of one project or as All threads.
import { useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, CircleAlert, Ellipsis, Inbox, MessagesSquare, Plus, Settings2 } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { cn } from "@/lib/utils";
import { elsewhereLabel, waitingElsewhere } from "@/lib/attention";
import { isLive, isOpenGroup, sessionState, workingCount } from "@/lib/session-state";
import { heldNote } from "@/lib/factory-state";
import { projectRows, projectSummary } from "@/lib/project-rows";
import { COLLAPSED, GROUPS, SETTLED_OPEN, shortName, sidebarSections, threadAgents, threadGroups, unthreaded, workingTime, type Agent, type GroupId, type PatternRun, type Thread, type ThreadRow } from "@/lib/thread-groups";
import { helperRows, isHelper } from "@/lib/helper-threads";
import { AutomationRuns } from "./automation-runs";
import { HelperThreads } from "./helper-threads";
import { ITEM, LABEL, MENU, SEP } from "./menu-classes";
import { PrBadges } from "./pr-badges";
import { ThreadMenu } from "./thread-menu";
import { ThreadStates } from "./thread-states";
export { ITEM, LABEL, MENU } from "./menu-classes";
import { RenameDialog } from "./thread-dialogs";
import { ProjectMenuItems, useProjectMenu, type MenuState } from "./project-menu";
import { AgentName, HarnessMark } from "./agent-mark";
import { SessionTree, missingSession, type ListenSession, type OpenSession } from "./thread-sessions";
import { Dot, StateText, ago } from "./chat-shared";
import { Logo } from "./logo";
import { FactoryButton, type FactoryBrief } from "./factory-control";
import { MessageSearch } from "./message-search";
import { ThreadAgentLine, leadAgent } from "./thread-agent-line";
import { TasksStrip } from "./tasks-strip";
import { SidebarPages } from "./project-tabs";
import { LiveLine } from "./live-line";
import { FleetThreadList, UnreadCount, type UnreadFilter } from "./fleet-threads";
import { openSessionPick } from "@/lib/session-panel-route";
import type { FleetThreads } from "@/lib/fleet-threads";
type Project = { id: string; waiting?: number; paused?: boolean; folder?: string };
type Selected = { level: string; current?: string; project?: string; session?: string; tab?: string; thread?: string };
type Navigate = (next: Record<string, unknown>) => void;
type Data = {
  project?: string; projects: Project[]; factories?: Record<string, FactoryBrief>; agents: Agent[]; threads?: Thread[]; closedProjects?: string[]; autoProjects?: string[];
  decisions?: unknown[]; mode?: string; hosted?: boolean; runs?: PatternRun[]; tasks?: { tasks?: Parameters<typeof TasksStrip>[0]["tasks"] };
  // Sessions per project, as {running, inactive}: a live turn counts as running (web/lib/session-state.js sessionCounts).
  projectCounts?: Record<string, { running: number; inactive: number }>;
  // The held, failed and offline sessions projectCounts leaves out (quietCounts).
  projectQuiet?: Record<string, { afk?: number; failed?: number; offline?: number }>;
  // The one attention count (open approvals, unanswered questions and builds to review), the same on the switcher, Home and Waiting on you.
  attention?: number;
  // This project's count: the Waiting on you header and the tab badge show it.
  projectAttention?: number;
  // The items behind attention (web/lib/attention.js waitingItems).
  waitingItems?: { project: string; from?: string; owner?: string }[];
  // Every project's threads, capped (web/lib/fleet-threads.ts).
  fleet?: FleetThreads;
};
export type SidebarProps = {
  data: Data; selected: Selected; now: number; navigate: Navigate; ready: boolean; disabled: boolean;
  newThread: (project: string) => void; projectAction: (path: string, name: string) => void;
  counts: { tasks: number; waiting: number; patterns: number }; decisions: number;
  openRepo?: () => void; openInfo?: (project: string) => void; signOut?: () => void; account?: string;
  // On a phone the page's header and bottom rows hold everything but the threads.
  phone?: boolean; unreadFilter?: UnreadFilter;
  controls?: ReactNode; openTasks?: () => void; listen?: ListenSession;
  threadAction?: ThreadAction; archiveThreads?: (ids: string[]) => void; stop?: (session: string) => void;
  openFactory?: (project: string) => void;
};
// One POST /api/thread op on one thread: rename {title}, pin {pinned}, status {status}.
export type ThreadAction = (op: "rename" | "pin" | "status", thread: string, fields: Record<string, unknown>, done: string) => void;


/** The mark and wordmark; together they are the way home. */
function Wordmark({ current, navigate }: { current: boolean; navigate: Navigate }) {
  return <button type="button" data-tap onClick={() => navigate({ level: "home" })} aria-current={current ? "page" : undefined} title="Home: every project"
    className="flex items-center gap-2 rounded-md px-1 text-xl font-extrabold tracking-tight text-foreground">
    <Logo/><span>temmo</span>
  </button>;
}

/** The project picker: the current project's full name, its waiting count, and every project with what is running in it. */
function ProjectSwitcher({ data, current, navigate, menu }: { data: Data; current: string; navigate: Navigate; menu: MenuState }) {
  const waiting = data.attention ?? data.projects.reduce((sum, item) => sum + (item.waiting || 0), 0);
  const rows = projectRows(data.projects, data.projectCounts, data.projectQuiet);
  const name = current || "All projects";
  return <Menu presentation="auto">
    <MenuTrigger aria-label={name + (waiting > 0 ? `, ${waiting} waiting on you` : "")} className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm font-medium hover:bg-sidebar-accent data-open:bg-sidebar-accent max-md:min-h-11">
      <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
      {waiting > 0 && <span className="shrink-0 text-xs font-medium text-primary" aria-label={waiting + " waiting on you"}>{waiting}</span>}
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground"/>
    </MenuTrigger>
    <MenuContent align="start" className={cn(MENU, "max-h-(--available-height) w-(--anchor-width) min-w-64 overflow-y-auto")}>
      <MenuItem className={ITEM} onSelect={() => navigate({ level: "home" })}>
        <span className="flex-1">All projects</span>{!current && <Check aria-hidden className="size-3.5"/>}
      </MenuItem>
      <MenuSeparator className={SEP}/>
      {current && <><ProjectMenuItems menu={menu} project={current}/><MenuSeparator className={SEP}/></>}
      {rows.map(row => <MenuItem key={row.id} className={cn(ITEM, "items-start")} onSelect={() => navigate({ project: row.id, level: "project" })}>
        {/* A div, not a span: a reader that takes the row's first span must get the id alone (the Home row's contract,
            tools/smoke-ui.mjs). */}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="break-all" data-project-id={row.id}>{row.id}</span>
          {(projectSummary(row) || row.paused) && <span className="text-xs text-muted-foreground" data-project-counts={row.id}>
            {[projectSummary(row), heldNote(data.factories?.[row.id])].filter(Boolean).join(" · ")}
          </span>}
        </div>
        {row.waiting > 0 && <span className="shrink-0 text-xs font-medium text-primary">{row.waiting} waiting on you</span>}
        {row.id === current && <Check aria-hidden className="size-3.5 shrink-0"/>}
      </MenuItem>)}
    </MenuContent>
  </Menu>;
}

/** The phone's way to the entries the desktop switcher holds; it stands where the stream is this project's own. */
function PhoneProjectMenu({ menu, project }: { menu: MenuState; project: string }) {
  return <Menu presentation="auto">
    <MenuTrigger aria-label={"More for " + project} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground data-open:bg-sidebar-accent">
      <Ellipsis aria-hidden className="size-4"/>More
    </MenuTrigger>
    <MenuContent align="end" className={MENU}><ProjectMenuItems menu={menu} project={project}/></MenuContent>
  </Menu>;
}

/** One thread: waiting mark, title, its age or working time, where it runs, harness marks and PRs, then every session it holds. */
export function ThreadItem({ row, all, homes, selected, now, navigate, project, listen, disabled, act, rename, stop, folded = false }: {
  row: ThreadRow; all: Agent[]; homes?: Map<string, Thread>; selected: Selected; now: number; navigate: Navigate; project: string; listen?: ListenSession; disabled?: boolean; stop?: (session: string) => void;
  act?: ThreadAction; rename: (row: ThreadRow) => void; folded?: boolean;
}) {
  const open = (selected.level === "thread" && selected.thread === row.id)
    || (selected.level === "session" && Boolean(selected.session) && (row.sessions || []).includes(selected.session || ""));
  const working = workingTime(row, now);
  const waiting = row.shown === "waiting";
  // Activity since the operator last opened the thread: a bold title and a dot, so the state never rests on weight or color alone.
  const unread = row.unread === true;
  const go = (session: string) => navigate(openSessionPick({ project, thread: homes?.get(session) ?? row, harness: session.split("#")[0], session }));
  const byId = new Map(all.map(agent => [agent.id, agent]));
  const sessions = (row.sessions || []).map(id => byId.get(id) || missingSession(id));
  const busy = workingCount(sessions, threadAgents(sessions, all, homes), now);
  const held = sessions.some(agent => !agent.gone && sessionState(agent, now) === "afk");
  const [shut, setShut] = useState(folded);
  // A run row opens the run's transcript as the chat (hash subagent=<run id>).
  const openRun: OpenSession = (session, run) => run
    ? navigate({ project, level: "session", harness: session.split("#")[0], session, subagent: run })
    : go(session);
  const label = row.title || row.branch || row.id;
  const helpers = helperRows(row, all, homes);
  return <li className="flex min-w-0 flex-col">
    <div className="flex min-w-0 items-start">
      <button type="button" data-thread={row.id} data-working={busy || undefined} aria-current={open ? "true" : undefined} onClick={() => navigate({ project, level: "thread", thread: row.id })}
        className={cn("flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left hover:bg-sidebar-accent max-md:py-2.5", open && "bg-selected text-selected-foreground hover:bg-selected [&_.text-muted-foreground]:text-selected-foreground [&_.text-primary]:text-selected-foreground")}>
      <span className="flex min-w-0 items-center gap-2">
        {waiting && <span role="img" aria-label="Waiting on you" className="size-1.5 shrink-0 rounded-full bg-primary"/>}
        {unread && <span role="img" aria-label="Unread" data-unread className="size-1.5 shrink-0 rounded-full bg-foreground"/>}
        <span className={cn("min-w-0 flex-1 truncate", (open || waiting) && "font-medium", unread && "font-bold text-foreground")} title={row.title || row.branch || row.id}>{row.title || row.branch || row.id}</span>
        <span className={cn("shrink-0 text-xs tabular-nums", working ? "text-foreground" : "text-muted-foreground")} title={working ? "Working for " + working : undefined}>
          {working || (row.updatedAt ? ago(row.updatedAt, now) : "")}
        </span>
      </span>
      {(row.harnesses.length > 0 || (row.prs?.length || 0) > 0) && <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="flex shrink-0 items-center">{row.harnesses.map(peer => <HarnessMark key={peer} peer={peer} className="size-3.5"/>)}</span>
        <ThreadAgentLine agent={leadAgent(row, sessions)} now={now}/>
        <PrBadges prs={row.prs}/>
      </span>}
      {row.failed && <span data-failed className="flex min-w-0 items-center gap-1.5 text-xs text-destructive"><CircleAlert aria-hidden className="size-3 shrink-0"/><span className="shrink-0 font-medium">Failed</span><span className="min-w-0 truncate text-muted-foreground" title={row.failed}>{row.failed}</span></span>}
      {busy > 0 && <span className="flex items-center gap-1.5 text-xs text-foreground"><Dot state="working" silent/>{busy} working</span>}
      <ThreadStates row={row} project={project} held={held}/>
      </button>
      {act && <ThreadMenu row={row} label={label} act={act} rename={rename} disabled={disabled} project={project} now={now}/>}
      {sessions.length + helpers.length > 0 && <button type="button" aria-expanded={!shut} aria-label={(shut ? "Show" : "Hide") + " sessions in " + label} onClick={() => setShut(!shut)}
        className="mt-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground max-md:mt-0 max-md:size-11">
        <ChevronDown aria-hidden className={cn("size-3.5 transition-transform motion-reduce:transition-none", shut && "-rotate-90")}/>
      </button>}
    </div>
    {sessions.length > 0 && !shut && <SessionTree sessions={sessions} all={all} homes={homes} label={"Sessions in " + (row.title || row.id)} title={row.title} selected={selected} now={now} open={openRun}
      listen={listen ? { thread: row, set: listen, disabled } : undefined} stop={stop}/>}
    {helpers.length > 0 && !shut && <HelperThreads helpers={helpers} count={(row.helperCount || 0) - ((row.helpers || []).length - helpers.length)} project={project} selected={selected.thread} now={now} open={navigate}/>}
  </li>;
}

/** One session outside any thread: glyph, short name, and its state. */
function SessionItem({ agent, name, selected, now, onOpen }: { agent: Agent; name: string; selected: Selected; now: number; onOpen: () => void }) {
  const state = sessionState(agent, now);
  const current = selected.level === "session" && selected.session === agent.id;
  return <li>
    <button type="button" data-session={agent.id} aria-current={current ? "page" : undefined} onClick={onOpen}
      className={cn("flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-sidebar-accent max-md:py-2", current && "font-medium text-foreground", !current && "text-muted-foreground")}>
      <AgentName address={agent.id} name={name} className="flex-1"/>
      {isOpenGroup(state) || state === "failed" ? <StateText state={state}/>
        : agent.lastMessageAt ? <span className="shrink-0 text-xs">{ago(agent.lastMessageAt, now)}</span> : null}
    </button>
  </li>;
}

function Group({ id, label, rows, count, elsewhere = 0, openElsewhere, children }: { id: GroupId | "sessions" | "inactive" | "helpers"; label: string; rows: number; count?: number; elsewhere?: number; openElsewhere?: () => void; children: ReactNode }) {
  // Null until the operator toggles, so a Settled group that grows long once the snapshot lands still starts collapsed.
  const [toggled, setOpen] = useState<boolean | null>(null);
  const open = toggled ?? (!COLLAPSED.includes(id as GroupId) && id !== "inactive" && id !== "helpers" && !(id === "settled" && rows > SETTLED_OPEN));
  if (!rows && !elsewhere) return null;
  return <section aria-label={label} data-group={id}>
    <h3>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1 rounded-sm px-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground max-md:py-2">
        <ChevronRight aria-hidden className={cn("size-3 transition-transform motion-reduce:transition-none", open && "rotate-90")}/>
        <span className={cn(id === "waiting" && "text-primary")}>{label}</span>
        {count !== 0 && <span className="tabular-nums">{count ?? rows}</span>}
      </button>
    </h3>
    {open && rows > 0 && <ul className="flex flex-col">{children}</ul>}
    {open && elsewhere > 0 && <button type="button" onClick={openElsewhere} data-waiting-elsewhere={elsewhere}
      className="flex min-h-9 w-full items-center rounded-md px-2 text-left text-xs text-primary hover:bg-sidebar-accent max-md:min-h-11">{elsewhereLabel(elsewhere, rows)}</button>}
  </section>;
}

/** The project the sidebar shows: none on Home, in the inbox, in Recent progress or on the phone's Projects page. */
export function sidebarProject(data: Data, selected: Selected) {
  return ["home", "inbox", "progress", "projects", "settings"].includes(selected.level) || (["pull-requests", "threads"].includes(selected.level) && !selected.project) ? "" : selected.project || data.project || "";
}

/** Opens the Decisions page; marked current while it is open. */
function DecisionsButton({ count, current, navigate }: { count: number; current: boolean; navigate: Navigate }) {
  return <button type="button" onClick={() => navigate({ level: "inbox" })} aria-current={current ? "page" : undefined}
    className={cn("flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent max-md:hidden", current && "bg-selected font-semibold text-selected-foreground hover:bg-selected [&_.text-muted-foreground]:text-selected-foreground [&_.text-primary]:text-selected-foreground")}>
    <Inbox aria-hidden className="size-4 text-muted-foreground"/>
    <span className="flex-1">Decisions</span>
    {count > 0 && <span className="text-xs font-medium tabular-nums text-primary"><span className="sr-only">, </span>{count}<span className="sr-only"> waiting on you</span></span>}
  </button>;
}

/** The way to Settings: the desktop footer; the phone's fourth tab is its own button. */
export function SettingsButton({ navigate, open = false }: { navigate: Navigate; open?: boolean }) {
  return <button type="button" onClick={() => navigate({ level: "settings" })} aria-current={open ? "page" : undefined}
    className="flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground aria-[current]:bg-selected aria-[current]:font-semibold aria-[current]:text-selected-foreground max-md:min-h-11">
    <Settings2 aria-hidden className="size-4"/>Settings
  </button>;
}

export function ThreadSidebar(props: SidebarProps) {
  const { data, selected, now, navigate, newThread, disabled, controls, phone } = props;
  const current = sidebarProject(data, selected);
  const menu = useProjectMenu({ data, current, now, disabled, navigate, projectAction: props.projectAction, openInfo: props.openInfo, archiveThreads: props.archiveThreads });
  // Every view of no project lists the projects, All projects > Pull requests included.
  const home = selected.level === "home" || !current;
  const all = home ? [] : data.agents || [];
  const agents = all.filter(agent => !agent.gone);
  const threads = home ? [] : data.threads || [];
  const { mine: groups, helpers, automation, homes } = sidebarSections(threads, all, now, data.tasks?.tasks || [], data.runs || []);
  const here = (data.waitingItems || []).filter(item => item.project === current);
  const loose = unthreaded(agents, threads);
  const live = loose.filter(agent => isLive(agent, now) || agent.online);
  const idle = loose.filter(agent => !(isLive(agent, now) || agent.online));
  const paused = data.projects.some(item => item.id === current && item.paused);
  const [renaming, setRenaming] = useState<ThreadRow | null>(null);
  const filter = props.unreadFilter;
  const unread = Object.values(threadGroups(threads, all, now, data.tasks?.tasks || [])).flat().filter(row => row.unread && row.status !== "archived" && !isHelper(row));
  const threadRow = (row: ThreadRow) => <ThreadItem key={row.id} row={row} all={all} homes={homes} selected={selected} now={now} navigate={navigate} project={current} listen={props.listen} disabled={disabled}
    act={props.threadAction} rename={setRenaming} stop={props.stop} folded={phone}/>;
  const sessionRow = (agent: Agent) => <SessionItem key={agent.id} agent={agent} name={shortName(agent)} selected={selected} now={now}
    onOpen={() => navigate(openSessionPick({ project: current, threads, harness: agent.peer || agent.id.split("#")[0], session: agent.id }))}/>;
  return <div className="relative flex h-full min-h-0 flex-col">
    {!phone && <header className="flex flex-col gap-1 px-2 pb-2 pt-3">
      <div className="flex min-h-9 items-center gap-2 px-1">
        <Wordmark current={selected.level === "home"} navigate={navigate}/>
        {/* The deploy banner ("deployed: <branch>") renders into this slot. */}
        <div data-slot="deploy-banner" className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground empty:hidden"/>
      </div>
      <ProjectSwitcher data={data} current={current} navigate={navigate} menu={menu}/>
      <DecisionsButton count={props.decisions} current={selected.level === "inbox"} navigate={navigate}/>
    </header>}
    {!phone && current && <SidebarPages project={current} selected={selected} navigate={navigate}/>}
    {/* Below the project's menu, which must not move when the last live thread ends. */}
    {!phone && current && <LiveLine sidebar={props}/>}
    {!phone && !home && current && <TasksStrip tasks={data.tasks?.tasks || []} openTask={id => navigate({ project: current, level: "tasks", task: id })}
      openBoard={props.openTasks || (() => navigate({ project: current, level: "tasks" }))}/>}
    {current && <div className={cn("px-2 pb-2", phone && "pt-1")}>
      {!phone && <button type="button" aria-label={"New thread in " + current} onClick={() => newThread(current)} disabled={disabled || paused} title={paused ? "The factory control holds new work" : undefined}
        className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent disabled:opacity-50 max-md:min-h-11">
        <Plus aria-hidden className="size-4 text-muted-foreground"/>New thread
      </button>}
      {phone && <div className="flex gap-1">
        <button type="button" onClick={() => navigate({ project: current, level: "project" })}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent">
          <MessagesSquare aria-hidden className="size-4 text-muted-foreground"/>Project chat
        </button>
        <PhoneProjectMenu menu={menu} project={current}/>
      </div>}
    </div>}
    {!data.hosted && !(phone && home) && <div className={cn("px-2 pb-2", current && "-mt-2")}><MessageSearch now={now} navigate={navigate}/></div>}
    <div data-sidebar-list className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-3">
    {home && data.fleet && filter && <FleetThreadList fleet={data.fleet} now={now} filter={filter} open={row => navigate({ project: row.project, level: "thread", thread: row.id })}/>}
    {!(phone && home) && <nav aria-label="Threads" className="flex flex-col gap-2">
      {home ? <><h2 className="px-2 text-sm font-bold text-foreground">Projects</h2><ul className="flex flex-col">
        {projectRows(data.projects, data.projectCounts, data.projectQuiet).map(row => {
          const factory = data.factories?.[row.id];
          const summary = projectSummary(row), held = row.paused && factory?.state !== "draining", word = factory && props.openFactory;
          return <li key={row.id} className="relative">
            <button type="button" onClick={() => navigate({ project: row.id, level: "project" })} data-project-row={row.id}
              className="flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent max-md:py-2.5">
              {/* A div, not a span: the row's first span must stay the id alone (tools/smoke-ui.mjs reads it). */}
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex min-w-0 items-start gap-2">
                  <span className="min-w-0 flex-1 truncate" title={row.id} data-project-id={row.id}>{row.id}</span>
                  {row.waiting > 0 && <span className="shrink-0 text-xs font-medium text-primary">{row.waiting} waiting on you</span>}
                </div>
                {/* The factory word lies over this line's right end: a button cannot hold a button. */}
                {(summary || held || word) && <div className={cn("flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-muted-foreground", word && "pr-32")}>
                  {summary && <span data-project-counts={row.id}>{summary}</span>}
                  {held && <span>new work held</span>}
                </div>}
              </div>
            </button>
            {word && <FactoryButton className="absolute bottom-0.5 right-0 min-h-7" project={row.id} factory={factory} disabled={disabled} open={project => navigate({ project, level: "factory" })}/>}
          </li>;
        })}
        {props.openRepo && <li><button type="button" onClick={props.openRepo} disabled={disabled}
          className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent disabled:opacity-50 max-md:min-h-11">
          <Plus aria-hidden className="size-4 text-muted-foreground"/>Open a repo
        </button></li>}
      </ul></> : <>
        <section aria-labelledby="sidebar-mine" data-section="mine" className="flex flex-col gap-2">
        <div className="flex min-h-7 items-center gap-2 px-2">
          <h2 id="sidebar-mine" className="flex-1 text-sm font-bold text-foreground">{filter?.on ? "Unread threads" : "My threads"}</h2>
          {filter && <UnreadCount count={unread.length} filter={filter}/>}
        </div>
        {filter?.on ? unread.length > 0 ? <ul className="flex flex-col">{unread.map(threadRow)}</ul> : <p className="px-2 text-sm text-muted-foreground">No unread threads.</p> : <>
        {GROUPS.map(([id, label]) => <Group key={id} id={id} label={label} rows={groups[id].length} {...(id === "waiting" && {
          count: data.projectAttention ?? 0, elsewhere: waitingElsewhere(here, groups.waiting.flatMap(row => row.sessions || [])), openElsewhere: () => navigate({ level: "inbox" }) })}>
          {groups[id].map(threadRow)}
        </Group>)}
        <Group id="helpers" label="Helpers" rows={helpers.length}>{helpers.map(threadRow)}</Group>
        <Group id="sessions" label={threads.length ? "Sessions outside threads" : "Sessions"} rows={live.length}>{live.map(sessionRow)}</Group>
        <Group id="inactive" label="Inactive sessions" rows={idle.length}>{idle.map(sessionRow)}</Group>
        {threads.length + loose.length === 0 && <p className="px-2 py-4 text-sm text-muted-foreground">No threads yet. Start one with New thread.</p>}
        </>}
        </section>
        {!filter?.on && <AutomationRuns runs={automation} all={all} homes={homes} selected={selected} now={now} stop={props.stop}
          open={(session, run) => navigate(openSessionPick({ project: current, threads, harness: session.split("#")[0], session, ...(run ? { subagent: run } : {}) }))}/>}
      </>}
    </nav>}
    </div>
    {!phone && <footer className="flex items-center gap-1 px-2 py-1.5 shadow-[0_-1px_0_var(--sidebar-border)]">
      <SettingsButton navigate={navigate} open={selected.level === "settings"}/>
      <span className="flex-1"/>
      {controls}
    </footer>}
    <RenameDialog thread={renaming} close={() => setRenaming(null)} act={props.threadAction}/>
    {menu.dialog}
  </div>;
}
