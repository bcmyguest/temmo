"use client";
// The console shell: hash routing, the header for each level, the streamed screen (via useStream),
// pull-to-refresh, scroll memory, and the wiring from every action to its /api call.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, CircleStop, Coffee, CornerLeftUp, Eraser, GitPullRequest, Inbox, ListTodo, PanelLeft, PanelRight, Plus, RotateCw, Settings2, UserPlus } from "lucide-react";
import { ThreadPrimitive, getExternalStoreMessages } from "@assistant-ui/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChatContainerContent, ChatContainerRoot, ChatContainerScrollAnchor } from "@/components/ui/chat-container";
import { ScrollButton } from "@/components/ui/scroll-button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { contextMeter, filesRead } from "@/lib/context-view";
import { agentDetail } from "@/lib/agent-detail";
import { chatThread, markTurns, subagentThread } from "@/lib/chat-turns";
import { NewAgentComposer } from "./new-session";
import { PatternsPage } from "./patterns-page";
import { LandReviews } from "./land-reviews";
import { DeployedBanner } from "./land-panel";
import { UpdatesPaused } from "./updates-paused";
import { PrFlow } from "./pr-flow";
import { OutcomeRequest } from "./outcomes";
import { sentNotice } from "./cards";
import { ReviewTask, TaskBoard, TaskQuestionCard } from "./tasks";
import { afterClear, liveRows, projectThread, sessionTurns, withoutAnswered } from "@/lib/project-feed";
import { pendingSend, unconfirmed } from "@/lib/pending-sends";
import { projectViewCounts, selectionHash } from "@/lib/selection";
import { agentName } from "@/lib/sidebar";
import { compactBlocked } from "@/lib/harness-caps";
import { canInterrupt, canStop, moveBlocked, sessionState, stalledTurns } from "@/lib/session-state";
import { modeCommand } from "@/lib/approval-mode";
import { ActivityRow, Working } from "./activity";
import { RunRequests } from "./run-requests";
import { LoginNotice } from "./login-notice";
import { AutoMergeSetting } from "./auto-merge";
import { HostStartsSetting } from "./no-sandbox";
import { PreviewLinks, PreviewsSettings } from "./previews";
import { SurfaceContext, warmSurfaces } from "@/components/a2ui/surface";
import { NotifyToggle } from "./notify";
import { lastActivityOf } from "@/lib/thread-unread";
import { readFleet } from "@/lib/fleet-threads";
import { DecisionQueue, WaitingItem } from "./decisions";
import { ProgressFeed } from "./progress-feed";
import { SessionList, SessionMenu, StateChip, SubagentList } from "./home";
import { FleetTabs } from "./fleet-tabs";
import { MoveModel } from "./move-model";
import { StallNotice } from "./stall-notice";
import { RunningCount } from "./subagent-runs";
import { Shipped } from "./shipped";
import { CompactionMap } from "./compactions";
import { activityRows, groupSubagents, subagentLabel } from "@/lib/activity-rows";
import { openItems } from "@/lib/attention";
import { readError, readResult } from "@/lib/action-result";
import { diffRevision } from "@/lib/diff-revision";
import { TaskViewMenu } from "./task-view-menu";
import { goPhone, isChat, openOnPhone } from "@/lib/phone-history";
import { applySessionPanelTabPromotion, openSessionPick } from "@/lib/session-panel-route";
import { keepScroll } from "@/lib/keep-scroll";
import { recentProjects } from "@/lib/recent-projects";
import { conversationKey, views } from "@/lib/view-memory";
import { ChatRuntimeProvider } from "@/components/chat/thread";
import { Dot, StateText, ago, peerOf, seatOf, short } from "./chat-shared";
import { api, selection, signOut, streamOf } from "./chat-api";
import { useStream } from "./chat-stream";
import { ActionNotice, useActionNotices, useOpenFailures } from "./action-notice";
import { AWAY_STATES, AfkToggle } from "./chat-sidebar";
import { FoundBanner, showFound, useFound } from "./found-messages";
import { RecentThreads } from "./fleet-threads";
import { FactoryControl, FactoryLine } from "./factory-control";
import { MessageSearch } from "./message-search";
import { ProjectTabs, isProjectTab } from "./project-tabs";
import { ProjectsPage } from "./projects-page";
import { SidebarMenu, ThreadSidebar } from "./thread-sidebar";
import { PhoneNav } from "./phone-nav";
import { SessionPanel } from "./session-panel";
import { ThreadSwitcher } from "./thread-switcher";
import { ThreadAgents } from "./thread-agents";
import { Problem } from "./problem";
import { ThreadPlace } from "./thread-place";
import { AgentName } from "./agent-mark";
import { ScheduledJobs } from "./scheduled";
import { HarnessLessons } from "./lessons";
import { ConcurrencyLimits } from "./concurrency";
import { OpenRepo } from "./open-repo";
import { ProjectInfo } from "./project-info";
import { FallbacksSettings } from "./settings";
import { PlanUsage, UsageWarning } from "./plan-usage";
import { chatName, shortName } from "@/lib/thread-groups";
import { ChatMessage, CompletionRow, LiveRow, QueueRow } from "./chat-message";
import { Composer, modelsOf, useModels } from "./chat-composer";
const PULL_THRESHOLD_PX = 70;
const PULL_MAX_PX = 110;
const TICK_MS = 1000;
// The composer's runtime only sends; the thread list has its own runtime.
const NO_ENTRIES = [];
// A sent message whose copy never arrives in the stream leaves the chat after this long.
const PENDING_MS = 30_000;
// The panel tabs a session hash can name; "activity" alone means the chat with no panel.
const PANEL = ["diff", "pr", "subagents", "tasks", "raw"];
const WIDE = "(min-width: 768px)";
// A longer project name takes the phone header's two lines for itself.
const LONG_NAME = 20;
const USE_EVENTS = ["pointerdown", "wheel", "keydown"];
// The session's context: tokens used (with the window and a warning when one is known) and its files.
function ContextChip({ context, rows, open, setOpen }) {
  const meter = contextMeter(context);
  const loaded = context.files || [];
  const read = filesRead(rows);
  const tone = meter.level === "full" ? "border-destructive text-destructive" : meter.level === "warn" ? "text-foreground" : "text-muted-foreground";
  const warning = meter.level === "full" ? " · full" : meter.level === "warn" ? " · near full" : "";
  const chip = useRef(null);
  // The chip can be hidden when the menu opened the sheet, so focus goes back to the menu button then.
  const refocus = event => {
    event.preventDefault();
    (chip.current?.offsetParent ? chip.current : chip.current?.closest("header")?.querySelector("[aria-label^='Session actions']"))?.focus();
  };
  // A sheet fits any phone width; a popover anchored to the chip ran off the left edge at 390px.
  return <>
    <button ref={chip} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
      className={cn("flex items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs", tone)}>
      Context{meter.text && " " + meter.text}{warning}</button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" className="max-h-[80vh] overflow-y-auto break-words p-0" onCloseAutoFocus={refocus}>
        <div className="flex flex-col gap-3 px-4 pb-6 pt-4 text-xs">
          <SheetTitle className="text-base">Context</SheetTitle>
          <SheetDescription className="text-xs">{meter.text ? "Tokens in context: " + meter.text : "No usage reported yet."}</SheetDescription>
          <p className="font-medium">Files in context</p>
          {loaded.length ? <ul className="flex flex-col gap-1.5">{loaded.map(entry => <li key={entry.path} className="min-w-0 break-all font-mono" title={entry.path}>{entry.path}
            <span className="block text-muted-foreground">{entry.memory} · {entry.load.replace(/_/g, " ")}</span></li>)}</ul>
            : <p className="text-muted-foreground">None recorded. Claude reports them through its InstructionsLoaded hook.</p>}
          {/* Shown only once activity rows have loaded; before that, no reads are known, so the section stays out. */}
          {rows.length > 0 && <>
            <p className="font-medium">Files read</p>
            {read.length ? <ul className="flex flex-col gap-1.5">{read.map(entry => <li key={entry.path} className="min-w-0 break-all font-mono" title={entry.path}>{entry.path}
              <span className="text-muted-foreground"> · {entry.count}×</span></li>)}</ul>
              : <p className="text-muted-foreground">No file reads in the loaded activity.</p>}
          </>}
        </div>
      </SheetContent>
    </Sheet>
  </>;
}

/** True from md up, where the sidebar, chat and panel sit side by side. */
function useWide() {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const sync = () => setWide(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return wide;
}

export function Console({ account }) {
  const [selected, setSelected] = useState(selection);
  const stick = useRef(null);
  const [pull, setPull] = useState(0);
  // Threads this browser opened, id to the time it opened them: they read at once, before the server's next list.
  const [opened, setOpened] = useState({});
  // The thread list that holds only its unread ones: a project, "" for every project, or null. The count that turns it on sits in the list and on Home.
  const [unreadIn, setUnreadIn] = useState(null);
  const listProject = selected.project || "";
  const unreadOnly = unreadIn === listProject, setUnreadOnly = on => setUnreadIn(on ? listProject : null);
  const pullFrom = useRef(null);
  const pullRef = useRef(0);
  const [pullSide, setPullSide] = useState("top");
  const [outcomeProject, setOutcomeProject] = useState("");
  const [outcomeError, setOutcomeError] = useState("");
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [lessonsOpen, setLessonsOpen] = useState(false);
  const [concurrencyOpen, setConcurrencyOpen] = useState(false);
  // The project whose factory sheet is open, "" when closed.
  const [factoryOpen, setFactoryOpen] = useState("");
  const [openRepoOpen, setOpenRepoOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const wide = useWide();
  const { notice, setNotice, failed, settle, dismiss } = useActionNotices();
  const [replyTo, setReplyTo] = useState(null);
  const [creating, setCreating] = useState("");
  // The selection the new-agent composer opened from; closing it goes back there.
  const composeFrom = useRef(null);
  // The thread a new agent joins; "" starts a new thread.
  const [startThread, setStartThread] = useState("");
  // The prompt typed in the new-agent composer, kept here so a project switch carries it across.
  const [composerDraft, setComposerDraft] = useState("");
  const [working, setWorking] = useState(false);
  // The session whose Move to another model form is open; "" when none is.
  const [moving, setMoving] = useState("");
  const latestAction = useRef(0);
  const [now, setNow] = useState(Date.now);
  const route = useRef("");
  // The runtime's onNew bridge: the Composer registers its send handler here, so the primitive owns the
  // input state while the console keeps the send path (urgent, command, image flags live in the Composer).
  const sendBridgeRef = useRef(null);
  const [pending, setPending] = useState([]);
  const pendingCount = useRef(0);
  const { home, watching, subagents, inline, raw, listing, tasks, compactions, requested } = streamOf(selected);
  route.current = requested;
  // The live stream owns the screen it streams: data, activity, surfaces, readiness, and the reconnect ladder.
  const { data, activity, surfaces, ready, loadError, restore, retry } = useStream({ requested, route, account, onReady: () => setNow(Date.now()) });
  const openFailures = useOpenFailures(failed, data.agents, dismiss);
  // A search result's stored messages, shown instead of the live window.
  const finding = selected.at || "";
  const found = useFound(selected, selected.project || data.project || "");
  useEffect(() => { if (ready) warmSurfaces(); }, [ready]);
  // Every view but a chat remembers its scroll; Home and a Sessions list also their Dead group.
  const memoryKey = home ? selected.level : compactions ? "history " + (selected.project || data.project || "") : listing ? "sessions " + (selected.project || data.project || "") : "";
  // A chat opens at its newest message and follows it; every other view opens at its top and stays where it is.
  const feed = !home && !listing && !compactions;
  const [, remembered] = useState(0);
  useEffect(() => {
    // The found message scrolls to itself once it is drawn.
    if (finding) return;
    const list = stick.current?.scrollRef.current;
    if (!ready || !list) return;
    if (feed) { stick.current.scrollToBottom("instant"); return; }
    list.scrollTop = (memoryKey && views.get(memoryKey, {}).scrollTop) || 0;
  }, [ready, requested, feed, memoryKey, selected.subagent, finding]);
  // The library follows new messages only; on a phone the keyboard shortens the list, and a chat at its end stays there.
  useEffect(() => {
    const list = stick.current?.scrollRef.current;
    if (wide || !ready || !feed || finding || !list) return;
    const observer = new ResizeObserver(() => {
      const { state } = stick.current || {};
      if (!state?.isAtBottom) return;
      // A taller list also moves the scroll, which the library reads as the reader leaving unless a resize is marked, as it marks its own.
      state.resizeDifference ||= 1;
      state.scrollTop = state.targetScrollTop;
      requestAnimationFrame(() => setTimeout(() => { if (state.resizeDifference === 1) state.resizeDifference = 0; }, 1));
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [wide, ready, requested, feed, finding]);
  useEffect(() => {
    const list = stick.current?.scrollRef.current;
    if (!ready || !memoryKey || !list) return;
    const save = () => views.set(memoryKey, { ...views.get(memoryKey, {}), scrollTop: list.scrollTop });
    list.addEventListener("scroll", save, { passive: true });
    return () => list.removeEventListener("scroll", save);
  }, [ready, requested, memoryKey]);
  const [seenDecisions, setSeenDecisions] = useState(() => new Set());
  const [projectPanel, setProjectPanel] = useState(false);
  const markDecisionSeen = key => setSeenDecisions(seen => new Set(seen).add(key));
  const [inactiveOpen, setInactiveOpen] = useState(false);
  useEffect(() => {
    try { setInactiveOpen(localStorage.getItem("temmo:show-inactive") === "true"); } catch {}
  }, []);
  function rememberInactive(open) {
    setInactiveOpen(open);
    try { localStorage.setItem("temmo:show-inactive", String(open)); } catch {}
  }
  function rememberDead(open) {
    if (Boolean(views.get(memoryKey, {}).dead) === open) return;
    views.set(memoryKey, { ...views.get(memoryKey, {}), dead: open });
    remembered(n => n + 1);
  }
  useEffect(() => {
    const change = () => {
      const next = selection();
      // A hash change that keeps the same stream (a tab or subagent run over rows already loaded) keeps its state.
      const nextStream = streamOf(next).requested;
      const same = nextStream === route.current;
      // Set now so the old stream's events, until its effect closes it, are dropped.
      route.current = nextStream;
      setSelected(next);
      if (same) return;
      // A screen still in the cache is shown at once; the reconnected stream revalidates it. An uncached one keeps the
      // old snapshot's project list beside it until its own state frame arrives, so the sidebar never empties.
      restore(nextStream);
      latestAction.current++;
      setNotice(""); setReplyTo(null);
    };
    window.addEventListener("hashchange", change);
    // A phone that loads a chat came from a link: Back leads Home. A reload keeps the steps it had.
    if (!window.matchMedia(WIDE).matches && performance.getEntriesByType("navigation")[0]?.type === "navigate") openOnPhone(location.hash.slice(1), { replace: true });
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    // Relative times only; no network.
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  // Pull to refresh: a touch drag down from the top or up from the bottom past PULL_THRESHOLD_PX reconnects like Retry.
  // The scrolling element is StickToBottom.Content's outer div (overflow-y-auto via scrollClassName).
  function pullStart(event) {
    if (!event.currentTarget.firstElementChild) return;
    const list = event.currentTarget.firstElementChild;
    // The composer keeps focus after a send, so only a draft in it means the operator is typing.
    const typing = document.activeElement?.id === "composer" && Boolean(document.activeElement.value?.trim());
    const selecting = Boolean(window.getSelection?.()?.toString());
    const top = atTop(list), bottom = atBottom(list);
    pullFrom.current = (top || bottom) && !typing && !selecting && event.touches.length === 1 ? { y: event.touches[0].clientY, top, bottom } : null;
  }
  function pullMove(event) {
    if (pullFrom.current === null) return;
    const list = event.currentTarget.firstElementChild;
    const dy = event.touches[0].clientY - pullFrom.current.y;
    const side = dy > 0 && pullFrom.current.top && atTop(list) ? "top" : dy < 0 && pullFrom.current.bottom && atBottom(list) ? "bottom" : null;
    if (!side) { pullFrom.current = null; pullTo(0); return; }
    setPullSide(side);
    pullTo(Math.abs(dy));
  }
  function pullEnd() {
    const ready = pullFrom.current !== null && pullRef.current >= PULL_THRESHOLD_PX;
    pullFrom.current = null;
    pullTo(0);
    if (ready) retry();
  }
  function atTop(list) { return list.scrollTop <= 0; }
  function atBottom(list) { return list.scrollHeight - list.scrollTop - list.clientHeight <= 1; }
  function pullTo(px) { pullRef.current = px; setPull(px); }

  function navigate(next) {
    if (window.matchMedia(WIDE).matches) location.hash = selectionHash(next); else goPhone(selectionHash(next));
  }
  // The session tapped on a phone before the thread list loaded: its Diff may still open, until the next touch or key.
  const awaitsDiff = useRef("");
  useEffect(() => {
    const used = () => { awaitsDiff.current = ""; };
    for (const type of USE_EVENTS) window.addEventListener(type, used, { capture: true, passive: true });
    return () => { for (const type of USE_EVENTS) window.removeEventListener(type, used, { capture: true }); };
  }, []);
  function openSession(pick) {
    const next = openSessionPick({ threads: data.threads || [], project, ...pick });
    awaitsDiff.current = next.tab ? "" : next.session;
    navigate(next);
  }
  const project = selected.project || data.project || "";
  const models = useModels(project);
  const level = selected.level;
  // Opening a thread marks it read: the server records it and this browser shows it read at once. The open thread's new
  // posts and run events read as they arrive, so the mark runs again when its activity changes.
  const openedId = level === "thread" ? selected.thread || "" : "";
  const openedThread = (data.threads || []).find(item => item.id === openedId);
  const openedActivity = openedThread ? lastActivityOf(openedThread, data.agents) : 0;
  useEffect(() => {
    if (!openedId || !ready) return;
    setOpened(current => ({ ...current, [openedId]: Date.now() }));
    api("thread", { project, op: "seen", thread: openedId }).catch(() => {});
  }, [project, openedId, openedActivity, ready]);
  const shownThreads = useMemo(() => (data.threads || []).map(item => opened[item.id] > (item.seenAt || 0) ? { ...item, seenAt: opened[item.id] } : item), [data.threads, opened]);
  const fleet = useMemo(() => readFleet(data.fleetThreads, opened), [data.fleetThreads, opened]);
  const tasksView = level === "tasks";
  const composeTask = selected.composeTask || "";
  const taskLinks = useMemo(() => ({ project, ids: new Set(data.tasks?.tasks.map(task => task.id)) }), [project, data.tasks]);
  // The new-agent composer replaces the chat while it is open.
  const paused = data.projects.some(item => item.id === project && item.paused);
  const composing = level === "project" && Boolean(creating) && creating === project && ready && !paused;
  // The one waiting list (projectWaiting in web/server/ui.ts) without what expired since the snapshot, oldest first. Every badge and
  // the inbox, bell and Agenda read it, so an expired approval leaves them all at once.
  const allDecisions = ready ? openItems([...(data.decisions || []), ...(data.taskDecisions || []), ...(data.reviewDecisions || [])], now).sort((a, b) => a.time - b.time) : [];
  const waitingHere = allDecisions.filter(item => item.project === project);
  const counted = !ready ? data : { ...data, waitingItems: allDecisions, attention: allDecisions.length, projectAttention: waitingHere.length,
    projects: data.projects.map(item => ({ ...item, waiting: allDecisions.filter(decision => decision.project === item.id).length })) };
  const viewCounts = { ...projectViewCounts(ready ? data : undefined), waiting: ready ? waitingHere.length : 0 };
  const agent = level === "session" ? data.agents.find(item => item.id === selected.session) : undefined;
  const target = level === "session" ? selected.session : "all";
  const missing = level === "session" && !target;
  // A session the server lists as gone, or no longer lists at all: its row still opens what history remains.
  const ended = level === "session" && Boolean(target) && ready && (!agent || Boolean(agent.gone));
  const patterns = level === "patterns";
  const inbox = level === "inbox";
  const progressView = level === "progress", prsView = level === "pull-requests";
  // Two pages only a phone has: a thread list and Projects.
  const threadsView = level === "threads", projectsView = level === "projects";
  // Home's own overview: the other views of every project share its stream but not its cards.
  const overview = level === "home";
  const identity = agentName(agent);
  const sessionLabel = !agent?.generatedName ? agent?.name : "";
  // A picked project's own views read alike: the header's kicker names the project and its h1 the view. A session keeps
  // its own name; Home and the inbox are not inside a project.
  const projectView = level === "project" ? "Chat" : level === "tasks" ? "Tasks" : level === "patterns" ? "Teams" : level === "compactions" ? "History" : "";
  const title = projectsView ? "Projects" : threadsView ? "All threads" : inbox ? "Decisions" : progressView ? "Recent progress" : prsView ? "Pull requests" : home ? "Home" : level === "session" ? identity || sessionLabel || short(selected.session) || "Sessions"
    : level === "thread" ? "Thread" : projectView || project;
  const openCard = (node, run = "") => openSession({ project: node.project, harness: node.harness || peerOf(node.id), session: node.id, run });
  const openRaw = node => navigate({ project: node.project, level: "session", harness: node.harness || peerOf(node.id), session: node.id, tab: "raw" });
  const placeholder = composeTask ? `Message about #${composeTask}…` : "Write a message…";
  const currentThread = level === "thread" ? (data.threads || []).find(item => item.id === selected.thread)
    : level === "session" && selected.session ? (data.threads || []).find(item => (item.sessions || []).includes(selected.session)) : undefined;
  // Only the thread view posts to the thread's channel; a session's chat, even a thread member's, is a direct chat no other session reads.
  const channelThread = level === "thread" ? currentThread : undefined;
  const panelDiffRevision = useMemo(() => diffRevision(activity, currentThread?.sessions || [selected.session]), [activity, currentThread, selected.session]);
  useEffect(() => {
    // The query itself: `wide` still holds its first value, true, when a phone's first effects run.
    const phone = !window.matchMedia(WIDE).matches;
    const tapped = awaitsDiff.current === selected.session && !document.getElementById("composer")?.value;
    applySessionPanelTabPromotion({ ready, keepClosed: phone && !tapped, level, project, selected, currentThread, hash: location.hash, navigate });
  }, [ready, wide, level, project, selected, currentThread]);
  const openThreads = (data.threads || []).filter(item => item.status !== "archived");
  const startingIn = startThread ? openThreads.find(item => item.id === startThread) : undefined;
  const routing = { project, target, session: level === "session" && Boolean(target), tasks: data.tasks?.tasks || [],
    thread: channelThread ? { id: channelThread.id, title: channelThread.title } : null,
    peers: data.projects.find(item => item.id === project)?.peers || [],
    patterns: data.patterns || [], hosted: data.hosted };
  // Posts an action and says how it ended; resolves { ok, result }. A failure shows wherever the operator is by then.
  async function attempt(sent) {
    const at = requested;
    const sequence = ++latestAction.current;
    const show = read => { settle(sent, read, at, at === route.current && sequence === latestAction.current); return read.ok; };
    const { path, payload, fallback, image, kind = path } = sent;
    setWorking(true);
    try {
      const result = await api(path, payload, image);
      // The session's terminal holds an unsent draft, so the composer asks first: nothing was sent, and nothing failed.
      if (result.draftHeld) return { ok: true, result };
      const ok = show(readResult(kind, result, fallback));
      void result.followup?.then(later => later && show(readResult(kind, later, fallback)));
      return { ok, result };
    } catch (err) { return { ok: show({ ok: false, ...readError(kind, err) }) }; }
    finally { setWorking(false); }
  }
  // A session command: resolves true only when the session ran it or the compaction was requested (the composer clears).
  async function runCommand(body) {
    const { result } = await attempt({ path: "command", payload: { project, target: selected.session, command: body }, fallback: "Command sent" });
    return result?.status === "succeeded" || result?.status === "requested";
  }
  // /mode from an approval card's menu: resolves true only when the runner changed the mode, so "Allow and switch" can follow.
  async function changeMode({ project: at = project, target: address, mode }) {
    const { result } = await attempt({ path: "command", kind: "mode", payload: { project: at, target: address, command: modeCommand(mode) }, fallback: "Permission mode sent" });
    return result?.status === "succeeded";
  }
  async function action(path, payload, fallback, image) {
    // A stop belongs to the turn on screen, named by the end of the one before it.
    const turn = path === "interrupt" ? { turnEndAt: data.agents.find(item => item.id === payload.target)?.turnEndAt ?? 0 } : {};
    const { ok, result } = await attempt({ path, payload: { project, ...payload }, fallback, image, ...turn });
    return result?.draftHeld ? "draftHeld" : ok;
  }
  // Moves the open session's thread to another harness:model and follows it to the new session.
  async function moveThread(from, to) {
    const at = requested;
    const { ok, result } = await attempt({ path: "handoff", payload: { project, target: from, switchTo: to }, fallback: `Moved to ${to}` });
    if (!ok || at !== route.current) return;
    setMoving("");
    if (result.session) navigate({ project, level: "session", harness: peerOf(result.session), session: result.session });
  }
  function closeMove() {
    const from = moving;
    setMoving("");
    (document.querySelector(`[data-switch="${from}"]`) || document.querySelector(`[aria-label^="Session actions for ${from}"]`))?.focus();
  }
  // A tapped sender or @tag: a session address opens its thread, a bare harness name the session list.
  function openAddress(address) {
    const [peer, session] = String(address).split("#");
    if (!peer || peer === "all" || peer === "operator" || peer === "ntfy" || peer === "system") return;
    if (session) openSession({ harness: peer, session: address }); else navigate({ project, level: "session" });
  }
  // The raw view keeps every tool call as its own row; the timeline and subagents fold them into turns and runs.
  // A run link's window (selected.window) cuts the timeline to the rows of that schedule run.
  // A cleared chat starts at its clear marker: older messages and turns stay on the bus but leave the view.
  const cleared = (level === "project" || level === "session") && ready ? data.cleared || 0 : 0;
  const windowRows = useMemo(() => {
    const from = selected.window?.from;
    const to = selected.window?.to;
    const shown = afterClear(activity, cleared);
    return Number.isSafeInteger(from) && Number.isSafeInteger(to) ? shown.filter(row => row.time * 1000 >= from && row.time * 1000 <= to) : shown;
  }, [activity, selected.window, cleared]);
  const rows = useMemo(() => watching || inline ? groupSubagents(activityRows(windowRows)) : [], [watching, inline, windowRows]);
  // The raw panel keeps every tool call as its own row, newest first.
  const rawRows = useMemo(() => raw ? activityRows(windowRows).slice().reverse() : [], [raw, windowRows]);
  // A run's Go-to opens its transcript as the chat; an open panel on the same session stays open.
  const goRun = row => navigate({ project, level: "session", harness: peerOf(row.agent), session: row.agent, subagent: row.run, ...(row.agent === selected.session ? { tab: selected.tab, run: selected.run } : {}) });
  // The native subagent run whose transcript replaces the session's chat (hash subagent=<run id>).
  const subagentRun = level === "session" && selected.subagent ? rows.find(row => row.type === "subagent" && row.agent === selected.session && row.run === selected.subagent) : undefined;
  const leaveRun = () => navigate({ ...selected, project, subagent: "" });
  // Answers whose card is listed show in the card, so their bubbles stay out of both threads.
  const queue = level === "session" && ready ? data.messages.filter(item => item.queued && item.to === target) : [];
  const visible = useMemo(() => withoutAnswered(afterClear(level === "session" ? data.messages.filter(item => !item.queued) : data.messages, cleared)), [data.messages, level, cleared]);
  // A sent message shows at once with a clock until the stream returns the server's copy.
  const chat = useMemo(() => {
    const sending = pending.length ? unconfirmed(pending, data.messages, requested) : [];
    return sending.length ? [...visible, ...sending] : visible;
  }, [visible, pending, data.messages, requested]);
  // Clearing asks first; the strip above the chat offers Show earlier to undo it.
  function clearChat(session) {
    if (!window.confirm("Clear this chat? Earlier messages leave this view on every device; agents keep them and Show earlier brings them back.")) return;
    void action("clear-history", session ? { session } : {}, "Chat cleared");
  }
  // A run window keeps the chat messages that arrived during the same run, so they sit beside its rows.
  const scoped = useMemo(() => {
    const from = selected.window?.from;
    const to = selected.window?.to;
    return Number.isSafeInteger(from) && Number.isSafeInteger(to) ? visible.filter(item => item.time * 1000 >= from && item.time * 1000 <= to) : chat;
  }, [visible, chat, selected.window]);
  const turns = useMemo(() => sessionTurns(rows), [rows]);
  // The project chat shows finished turns and busy sessions, not every tool call.
  const live = useMemo(() => watching ? liveRows(turns, rows, now, new Set(data.agents?.filter(item => item.login).map(item => item.id))) : [], [turns, rows, watching, now, data.agents]);
  const thread = useMemo(() => markTurns(inline && selected.subagent ? (subagentRun ? subagentThread(subagentRun) : [])
    : inline ? chatThread(scoped, rows, selected.session)
    : watching ? projectThread(chat, turns)
    : chat.map(message => ({ message }))), [chat, scoped, turns, rows, inline, watching, selected.session, selected.subagent, subagentRun]);
  const entries = finding ? found.entries : thread;
  const showLatest = () => navigate({ ...selected, project, at: "" });
  const newSession = (id, thread = "") => {
    setStartThread(thread); setCreating(id); setComposerDraft("");
    const away = id !== project || level !== "project";
    composeFrom.current = away && id === project ? selected : null;
    if (away) navigate({ project: id, level: "project" });
  };
  // Starting in another project: the composer reopens there with the prompt typed so far, so nothing is retyped.
  const switchProject = (id, draft) => {
    if (!id || id === project) return;
    setStartThread(""); setComposerDraft(draft); setCreating(id);
    if (!composeFrom.current) composeFrom.current = selected;
    navigate({ project: id, level: "project" });
  };
  // Closing the composer returns to the chat it opened from; one opened in the project chat stays there.
  const closeComposer = () => {
    setCreating("");
    setComposerDraft("");
    const from = composeFrom.current;
    composeFrom.current = null;
    if (from && location.hash.slice(1) === selectionHash({ project, level: "project" })) navigate(from);
  };
  async function startSession(payload) {
    try { return await api("start", { project, ...payload }); } catch (err) { return { status: "failed", detail: err.message }; }
  }
  // Pattern saves, copies, deletes and operator advances all post to the pattern action; a failure comes back as { error }.
  async function patternCall(payload) {
    try { return await api("pattern", payload); } catch (err) { return { error: err.message }; }
  }
  // Close, reopen and delete a project; Delete asks first and leaves the repo, worktrees and message history alone.
  async function projectAction(path, name) {
    if (path === "request-outcome") {
      setOutcomeError("");
      setOutcomeProject(name);
      return;
    }
    if (path === "delete" && !window.confirm("Delete " + name + " from the project registry? Its repo, worktrees and message history stay. Live sessions in its repo will re-home under the folder name.")) return;
    const done = await action(path, { project: name }, path === "close" ? "Closed" : path === "reopen" ? "Reopened" : "Deleted");
    if (done && path !== "reopen" && name === (selected.project || data.project)) navigate({ level: "home" });
  }
  const panel = level === "session" && selected.session && PANEL.includes(selected.tab) ? selected.tab : "";
  const setPanel = tab => navigate({ ...selected, project, tab, run: "" });
  // Every project's threads on a phone, all or only the unread.
  const showThreads = unread => { setUnreadIn(unread ? "" : null); navigate({ level: "threads" }); };
  // What the Decisions page and the Agenda give each waiting item.
  const itemProps = { now, disabled: working, action, setMode: changeMode, TaskQuestionCard, ReviewTask,
    openTask: (at, id) => navigate({ project: at, level: "tasks", task: id }) };
  const agentStates = useMemo(() => new Map((data.agents || []).filter(item => !item.gone).map(item => [item.id, sessionState(item, now)])), [data.agents, now]);
  const ownerDot = useCallback(address => <Dot state={agentStates.get(address) || "offline"}/>, [agentStates]);
  // The board's props, shared by the Tasks level and the panel's Tasks tab.
  const boardProps = {
    project, board: ready ? data.tasks : null, ownerDot, now, landControl: ready && <LandReviews landing={data.landing} openable={data.openable} disabled={working} onLand={() => action("land-reviews", {}, "Landing reviews")}/>,
    outcomeControls: { act: action, disabled: working, paused },
    back: () => navigate({ project, level: "tasks" }), compose: id => navigate({ project, level: "project", composeTask: id }),
    continuation: { harnesses: paused ? [] : data.startable || [], launch: (id, harness) => action("continue-builder", { id, harness }, "Replacement started") },
    inspect: id => navigate({ project, level: "tasks", task: id }),
    move: (id, status) => action("move-task", { id, status }, "Task moved"),
    recover: (id, harness) => action("recover-builder", { id, harness }, "Builder started"),
    markSeen: () => action("shipped-seen", {}, "Marked seen"),
    review: (id, decision, note, packet) => action("review", { id, decision, note, ...packet }, decision === "accept" ? "Build accepted" : "Build returned"),
    waiting: waitingHere, renderWaiting: item => <WaitingItem item={item} {...itemProps}/>,
    open: address => openSession({ harness: address.split("#")[0], session: address }),
  };
  // The project chat's panel holds only Tasks; it lives in state because project&tab=tasks is the old link to the board.
  const shownPanel = panel || (level === "project" && projectPanel ? "tasks" : "");
  const closePanel = () => level === "session" ? setPanel("activity") : setProjectPanel(false);
  const openTasks = () => level === "session" && selected.session ? setPanel("tasks") : level === "project" ? setProjectPanel(true) : navigate({ project, level: "tasks" });
  // A phone shows one screen at a time.
  const phoneChat = !wide && isChat({ ...selected, project });
  // A project's Threads, Tasks and PRs stand as tabs under its name there, on the sidebar's tone with the thread lists and Projects.
  const phoneTabs = !wide && Boolean(selected.project) && isProjectTab(level);
  const phoneList = phoneTabs || (!wide && (threadsView || projectsView));
  // One control: in the header of the screen shown, or behind a phone chat's menu, whose header has room for one icon.
  const awayProps = { mode: data.mode || "off", scope: data.afkScope, afk: data.afk, now, disabled: !ready || working, set: (change, done) => action("afk", change, done) };
  const headerRef = useRef(null);
  const chatMenu = () => headerRef.current?.querySelector('[aria-label^="Chat actions"], [aria-label^="Session actions for "]');
  const [awayOpen, setAwayOpen] = useState(false), [alertsOpen, setAlertsOpen] = useState(false);
  const barRef = useRef(null);
  const barMenu = () => barRef.current?.querySelector('[aria-label="Menu"]');
  // Alerts opens from the bar's Menu or a chat's menu, and closing it gives focus back to that one.
  const alertsOpener = useRef(barMenu);
  const alertsBy = opener => { alertsOpener.current = opener; requestAnimationFrame(() => setAlertsOpen(true)); };
  const awayControl = <AfkToggle {...awayProps} compact={level === "session"} open={awayOpen} onOpenChange={setAwayOpen} opener={chatMenu}/>;
  const awayState = AWAY_STATES[awayProps.mode] ?? AWAY_STATES.off;
  const awayMark = awayProps.mode !== "off", awayName = awayMark ? ", away " + awayState.toLowerCase() : "";
  const alertProps = { level: data.alerts, levelDisabled: !ready || working, setLevel: next => action("alerts", { level: next }, "Alerts set"),
    decisions: allDecisions, now, openInbox: () => navigate({ level: "inbox" }) };
  const threadProps = {
    data: { ...counted, threads: shownThreads, fleet: data.fleetThreads && fleet }, phone: !wide, unreadFilter: { on: unreadOnly, set: setUnreadOnly }, selected, now, navigate, ready, disabled: working, counts: viewCounts, decisions: allDecisions.length, openTasks,
    newThread: newSession, projectAction,
    listen: (thread, session, on) => action("thread", { op: "listen", thread, session, on }, on ? "Listening" : "Muted"),
    threadAction: (op, thread, fields, done) => action("thread", { op, thread, ...fields }, done),
    stop: session => action("interrupt", { target: session }, "Stop requested"),
    archiveThreads: ids => action("thread", { op: "archive", threads: ids }, "Archived " + ids.length),
    openSchedules: () => setSchedulesOpen(true), openLessons: () => setLessonsOpen(true), openConcurrency: () => setConcurrencyOpen(true), openRepo: () => setOpenRepoOpen(true), openInfo: setInfoOpen, openSettings: () => setSettingsOpen(true), account: account.user?.login, signOut: account.user ? signOut : undefined,
    openFactory: data.hosted ? undefined : setFactoryOpen,
    // Before the first state frame the bell shows this browser's last choice.
    controls: wide && <NotifyToggle {...alertProps}/>, openAlerts: wide ? undefined : () => alertsBy(barMenu),
  };
  // The session's display name: a set_identity name, else a few words of its title, else the thread's.
  const sessionName = level === "session" ? identity || chatName(agent, currentThread?.title) || short(selected.session) : "";
  // On a phone a chat's menu also holds the bar's sections.
  const sections = <>
    <DropdownMenuItem className="md:hidden" onSelect={() => requestAnimationFrame(() => navigate({ project, level: "threads" }))}><PanelLeft/>Threads</DropdownMenuItem>
    <DropdownMenuItem className="md:hidden" onSelect={() => navigate({ level: "inbox" })}><Inbox/>Decisions{allDecisions.length > 0 && <span className="ml-auto text-xs font-medium text-primary">{allDecisions.length} waiting on you</span>}</DropdownMenuItem>
    <DropdownMenuItem className="md:hidden" onSelect={() => navigate({ project, level: "tasks" })}><ListTodo/>Tasks</DropdownMenuItem>
    <DropdownMenuItem className="md:hidden" onSelect={() => navigate({ project, level: "pull-requests" })}><GitPullRequest/>PRs</DropdownMenuItem>
    <DropdownMenuItem className="md:hidden" onSelect={() => requestAnimationFrame(() => appMenuRef.current?.querySelector("button")?.click())}><Settings2/>Menu</DropdownMenuItem>
  </>;
  // A phone or a narrow column has no room for the wide header's buttons, so the menu holds them.
  const phoneItems = <>
    <DropdownMenuItem disabled={awayProps.disabled} onSelect={() => requestAnimationFrame(() => setAwayOpen(true))}><Coffee/>Away <span className="ml-auto text-xs text-muted-foreground">{awayState}</span></DropdownMenuItem>
    {level !== "project" && <DropdownMenuSeparator/>}
    {project && level !== "project" && <DropdownMenuItem className="md:hidden" disabled={working || paused} onSelect={() => newSession(project)}><Plus/>New thread</DropdownMenuItem>}
    {currentThread && !paused && <DropdownMenuItem className={cn(level !== "session" && "md:hidden")} disabled={working} onSelect={() => newSession(project, currentThread.id)}><UserPlus/>Add agent to this thread</DropdownMenuItem>}
    {level === "session" && <DropdownMenuItem onSelect={() => setPanel(panel ? "activity" : "diff")}><PanelRight/>{panel ? "Close panel" : "Open panel"}</DropdownMenuItem>}
    <DropdownMenuSeparator className="md:hidden"/>
    {sections}
    <DropdownMenuSeparator className="md:hidden"/>
  </>;
  // On a phone the project's name in a chat leads to the other projects.
  const projectButton = <button type="button" data-tap onClick={() => navigate({ level: "projects", current: project, from: "chat" })} aria-label={project + ": switch project"}
    className={cn("flex min-w-0 shrink-0 items-center gap-1 rounded-md font-medium text-foreground", level === "project" ? "max-w-full" : "max-w-[55%]")}><span className="truncate">{level === "project" ? "Project · " + project : project}</span><ChevronDown aria-hidden className="size-3.5 shrink-0"/></button>;
  const switcher = <ThreadSwitcher thread={currentThread} agents={data.agents || []} current={selected.session}
    open={session => session && openSession({ harness: session.split("#")[0], session })}/>;
  const appMenuRef = useRef(null);
  const phoneScreen = wide ? "" : phoneChat ? "chat" : level;
  const shownScreen = useRef(phoneScreen);
  // Swapping a phone's screens can take the focused control away, so focus moves to the first control of the one now shown.
  useEffect(() => {
    if (shownScreen.current === phoneScreen) return;
    const swapped = Boolean(shownScreen.current && phoneScreen), active = document.activeElement;
    shownScreen.current = phoneScreen;
    if (swapped && (!active || active === document.body || !active.checkVisibility())) headerRef.current?.querySelector("button:not(:disabled)")?.focus();
  }, [phoneScreen]);
  // A link made on a phone can name one of its own pages; a desktop shows that list beside the chat or Home.
  useEffect(() => {
    if ((threadsView || projectsView) && window.matchMedia(WIDE).matches) location.replace("#" + selectionHash(selected.project ? { project: selected.project, level: "project" } : { level: "home" }));
  }, [wide, threadsView, projectsView, selected.project]);
  const opening = ready && data.projects.some(item => item.id === selected.project) ? selected.project : "";
  useEffect(() => { recentProjects.open(opening); }, [opening]);
  // On a phone the panel covers the chat, so what came of an action shows on the one in view.
  const noticeIn = !wide && shownPanel ? "panel" : "main";
  const actionNotice = <ActionNotice notice={notice} failed={openFailures} at={requested} disabled={!ready || working} retry={attempt} dismiss={dismiss}/>;
  return <SurfaceContext.Provider value={{ surfaces, submit: payload => action("a2ui", payload, "Sent"), disabled: !ready || working }}><div className="flex h-dvh w-full flex-col overflow-hidden">
    <UpdatesPaused hold={data.updatesPaused}/><div className="flex min-h-0 w-full flex-1">
    {wide && <aside aria-label="Projects and threads" className="hidden w-72 shrink-0 bg-sidebar text-sidebar-foreground md:block"><ThreadSidebar {...threadProps}/></aside>}
    <Sheet open={schedulesOpen} onOpenChange={setSchedulesOpen}>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <SheetTitle className="sr-only">Scheduled jobs</SheetTitle>
        <SheetDescription className="sr-only">Scheduled jobs of the runner, read-only</SheetDescription>
        <div className="pt-4"><ScheduledJobs project={home ? "" : project} openRun={hash => { setSchedulesOpen(false); location.hash = hash.slice(1); }}/></div>
      </SheetContent>
    </Sheet>
    <Sheet open={lessonsOpen} onOpenChange={setLessonsOpen}>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <div className="px-4 pt-4"><SheetTitle>Harness lessons</SheetTitle>
        <SheetDescription>Learned from ended sessions, read-only</SheetDescription></div>
        <div className="pt-3"><HarnessLessons project={home ? "" : project}
          openTask={(owner, task) => { setLessonsOpen(false); navigate({ level: "tasks", project: owner, task }); }}/></div>
      </SheetContent>
    </Sheet>
    <Sheet open={concurrencyOpen} onOpenChange={setConcurrencyOpen}>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <div className="px-4 pt-4"><SheetTitle>Concurrency limits</SheetTitle>
        <SheetDescription>How many runs and sessions go at once</SheetDescription></div>
        <div className="pt-3">{concurrencyOpen && <ConcurrencyLimits/>}</div>
      </SheetContent>
    </Sheet>
    <Sheet open={Boolean(factoryOpen)} onOpenChange={open => !open && setFactoryOpen("")}>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <div className="px-4 pt-4"><SheetTitle className="break-all">Factory in {factoryOpen}</SheetTitle>
        <SheetDescription>When it starts work, and how much</SheetDescription></div>
        <div className="pt-3">{factoryOpen && <FactoryControl key={factoryOpen} project={factoryOpen}/>}</div>
      </SheetContent>
    </Sheet>
    <Sheet open={Boolean(infoOpen)} onOpenChange={open => !open && setInfoOpen("")}>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <div className="px-4 pt-4"><SheetTitle>Project info</SheetTitle>
        <SheetDescription>What it is called and where its code is</SheetDescription></div>
        <div className="pt-3">{infoOpen && <ProjectInfo key={infoOpen} project={infoOpen}/>}</div>
      </SheetContent>
    </Sheet>
    <Sheet open={openRepoOpen} onOpenChange={setOpenRepoOpen}>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <div className="px-4 pt-4"><SheetTitle>Open a repo</SheetTitle>
        <SheetDescription>It becomes a project with its factory on.</SheetDescription></div>
        <div className="pt-3">{openRepoOpen && <OpenRepo opened={project => { setOpenRepoOpen(false); navigate({ project, level: "project" }); }}/>}</div>
      </SheetContent>
    </Sheet>
    <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <div className="px-4 pt-4"><SheetTitle>Settings</SheetTitle>
        <SheetDescription>Fallback models for every team, in the order they are tried, starts without a sandbox, auto-merge and dev server previews</SheetDescription></div>
        <div className="pt-3">{settingsOpen && <><FallbacksSettings/><HostStartsSetting className="border-t px-4 py-4"/><AutoMergeSetting className="border-t px-4 py-4"/><PreviewsSettings/></>}</div>
      </SheetContent>
    </Sheet>
    <OutcomeRequest project={outcomeProject} close={() => setOutcomeProject("")} disabled={working} error={outcomeError}
      submit={async fields => {
        setWorking(true);
        setOutcomeError("");
        try {
          await api("request-outcome", { project: outcomeProject, ...fields });
          setOutcomeProject("");
          navigate({ project: outcomeProject, level: "tasks" });
        } catch (err) { setOutcomeError(err.message); }
        finally { setWorking(false); }
      }}/>
    <main className={cn("flex min-w-0 flex-1 flex-col", phoneList && "bg-sidebar")}>
      {!data.updatesPaused && <DeployedBanner deployed={data.deployed}/>}
      <header ref={headerRef} className={cn("@container relative z-10 flex min-h-12 shrink-0 items-center gap-2 bg-background px-3 py-1.5 shadow-surface max-md:min-h-15 max-md:gap-1 max-md:px-2 max-md:shadow-[0_1px_0_var(--border)]", phoneList && "bg-sidebar")}>
        {isChat({ ...selected, project }) && <Button variant="ghost" size="icon" className={cn("relative -ml-1.5 justify-start md:hidden", allDecisions.length > 0 && "w-11")} title="Back"
          aria-label={"Back" + (allDecisions.length ? `, ${allDecisions.length} waiting on you` : "")} onClick={() => history.back()}><ChevronLeft/>
          {allDecisions.length > 0 && <span aria-hidden className="absolute right-0 top-1/2 min-w-4 -translate-y-1/2 rounded-full bg-primary px-1 text-center text-[0.6875rem] font-medium leading-4 tabular-nums text-primary-foreground">{allDecisions.length}</span>}
        </Button>}
        {projectsView && selected.from === "chat" && <Button variant="ghost" size="icon" className="md:hidden" aria-label="Back" title="Back" onClick={() => history.back()}><ChevronLeft/></Button>}
        <div className={cn("min-w-0 flex-1", !phoneChat && !(projectsView && selected.from) && "max-md:pl-1.5")}>
          {level === "session" ? <>
            <div className="flex min-w-0 items-center gap-1.5 md:gap-2">
              {/* The agent names the header; the thread sits under it as the way back to the thread chat (docs/threads.md "Thread view"). */}
              <h1 className="min-w-0 truncate text-base font-semibold" title={selected.session}>
                {selected.session ? <AgentName address={selected.session} name={sessionName}/> : title}
              </h1>
              {switcher}
              {agent && <span className="shrink-0 max-md:hidden @max-[35rem]:hidden"><StateChip state={sessionState(agent, now)}/></span>}
              {agent && <span className="shrink-0 max-md:hidden @max-[48rem]:hidden"><RunningCount runs={agent.subagents} now={now}/></span>}
            </div>
            <p className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
              {wide ? <span className="max-w-[50%] shrink-0 truncate">{project}</span> : projectButton}
              {currentThread && <button type="button" data-tap onClick={() => navigate({ project, level: "thread", thread: currentThread.id })}
                aria-label={"Open the thread chat: " + (currentThread.title || currentThread.id)} title={"Open the thread chat: " + (currentThread.title || currentThread.id)}
                className="min-w-0 shrink truncate rounded-md underline-offset-2 hover:text-foreground hover:underline"><span className={cn(agent?.parent && "max-md:hidden")}>· </span>{currentThread.title || "Untitled"}</button>}
              {currentThread && <ThreadPlace place={currentThread.place} branch={currentThread.branch} className="shrink max-md:hidden @max-[35rem]:hidden"/>}
              {level === "session" && (agent?.modelControl?.current || agent?.model) && <span className="shrink-0 truncate max-md:hidden @max-[35rem]:hidden" title="Model">{agent.modelControl?.current || agent.model}</span>}
              {level === "session" && agent?.parent && <button type="button" data-tap onClick={() => openAddress(agent.parent)} title={"Started by " + agent.parent}
                aria-label={"Back to parent " + agent.parent} className="flex min-w-0 items-center gap-1 underline-offset-2 hover:underline">
                <CornerLeftUp className="size-3.5 shrink-0"/><span className="truncate">parent {short(agent.parent)}</span></button>}
            </p>
          </> : level === "thread" ? <>
            <div className="flex min-w-0 items-center gap-1.5">
              <h1 className="min-w-0 truncate text-base font-semibold">{currentThread?.title || "Thread"}</h1>
              {switcher}
            </div>
            <p className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
              {wide ? <span className="truncate">{project}</span> : projectButton}
              {currentThread && <ThreadPlace place={currentThread.place} branch={currentThread.branch} className="shrink"/>}
            </p>
          </> : phoneChat ? <>
            <h1 className="truncate text-base font-semibold leading-tight">{title}</h1>
            <p className="flex min-w-0 text-xs">{projectButton}</p>
          </> : phoneTabs ? <>
            {project.length <= LONG_NAME && <p className="text-xs text-muted-foreground">Project</p>}
            <h1 className="line-clamp-2 text-base font-semibold leading-tight wrap-anywhere">{project}</h1>
          </> : <>
            {!projectsView && <p className="truncate text-xs text-muted-foreground">{home || (prsView && !selected.project) ? "All projects" : project ? "Project · " + project : "Project"}</p>}
            <h1 className="truncate text-base font-semibold leading-tight">{title}</h1>
          </>}
        </div>
        {/* A phone hides the sidebar, so New thread repeats here as the header's first stop. With no project picked, its form names the project and picks another. */}
        {project && !selected.project && level !== "session" && level !== "thread" && <Button variant="ghost" size="icon" className="order-2 max-md:size-11 max-md:[&_svg]:size-5 md:hidden" aria-label="New thread" title="New thread"
          disabled={!ready || working} onClick={() => newSession(project)}><Plus/></Button>}
        {selected.project && level !== "session" && level !== "thread" && <Button variant="ghost" size="icon" className={cn("transition-colors md:hidden", level !== "project" && "order-2 max-md:size-11 max-md:[&_svg]:size-5")} aria-label={"New thread in " + project}
          title={paused ? "The factory control holds new work" : "New thread"} disabled={working || paused} onClick={() => newSession(project)}><Plus/></Button>}
        {/* On a phone, only the screen's + stands right of the Away control. */}
        {!phoneChat && awayControl}
        {(level === "session" || level === "thread") && currentThread && !paused && <Button variant="ghost" size="icon" className={cn("max-md:hidden", level === "session" && "@max-[35rem]:hidden")} aria-label={"Add agent to " + (currentThread.title || "this thread")}
          title="Add agent to this thread" disabled={working} onClick={() => newSession(project, currentThread.id)}><UserPlus/></Button>}
        {level === "session" && agent?.session && <div className="flex shrink-0 items-center gap-1 max-md:order-2 @max-[16rem]:-mr-2 @max-[16rem]:gap-0">
          {agent.modelControl && modelsOf(models, "claude").length > 0 && <select
            aria-label="Claude model" className="h-8 w-28 truncate rounded-md border bg-background px-2 text-sm max-md:hidden @max-[40rem]:hidden"
            value={agent.modelControl.current} disabled={!ready || working || agent.modelControl.busy}
            onChange={event => action("model", { target: selected.session, model: event.target.value }, "Model switched")}>
            <option value="" disabled>Default model</option>
            {Array.from(new Set([agent.modelControl.current, ...modelsOf(models, "claude")])).filter(Boolean)
              .map(model => <option key={model} value={model}>{model}</option>)}
          </select>}
          <span className="max-sm:hidden @max-[35rem]:hidden"><ContextChip context={agent.context || {}} rows={rows.filter(row => row.agent === agent.id)} open={contextOpen} setOpen={setContextOpen}/></span>
          {canStop(agent, now) && <Button variant="ghost" size="icon" className="max-md:hidden" aria-label={"Stop " + selected.session} title="Stop this agent's turn" disabled={!ready}
            onClick={() => action("interrupt", { target: selected.session }, "Interrupt requested")}><CircleStop/></Button>}
          <SessionMenu node={{ ...agent, project }} disabled={working} map={() => navigate({ project, level: "compactions" })} dispose={node => action("dispose", { project: node.project, target: node.id }, "Disposed")}
            raw={openRaw} focusAfter={() => document.querySelector("[data-move-model] select")} label={"Session actions for " + selected.session + awayName} mark={awayMark} detailsAction={<>
              {phoneItems}
              <DropdownMenuItem onSelect={() => requestAnimationFrame(() => setContextOpen(true))}>Context</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready || working || Boolean(compactBlocked(agent))} onSelect={() => action("compact", { target: selected.session }, "Compaction requested")}>
                <span className="flex max-w-64 flex-col">Compact{compactBlocked(agent) && <span className="text-xs">{compactBlocked(agent)}</span>}</span>
              </DropdownMenuItem>
              {agent.moveFrom && <DropdownMenuItem disabled={!ready || working || moveBlocked(agent)} onSelect={() => setMoving(selected.session)}>
                <span className="flex max-w-64 flex-col">Move to another model{moveBlocked(agent) && <span className="text-xs">Stop the running turn first</span>}</span>
              </DropdownMenuItem>}
              <DropdownMenuItem disabled={!ready || working} onSelect={() => clearChat(selected.session)}>Clear chat</DropdownMenuItem>
              {canInterrupt(agent, now) && <DropdownMenuItem disabled={!ready}
                onSelect={() => action("interrupt", { target: selected.session }, "Stop requested")}>Stop turn</DropdownMenuItem>}
              {agent.runnerStatus && <DropdownMenuItem variant="destructive" disabled={!ready}
                onSelect={() => window.confirm("End " + selected.session + "? Its run stops and it takes no more messages.") && action("end", { target: selected.session }, "Agent ended")}>End agent</DropdownMenuItem>}
            </>}/>
        </div>}
        {level === "session" && selected.session && !agent?.session && <span className="order-2 md:@min-[35rem]:hidden"><SessionMenu node={{ id: selected.session }} label={"Session actions for " + selected.session + awayName} mark={awayMark} detailsAction={phoneItems}/></span>}
        {level === "session" && selected.session && <Button variant={panel ? "secondary" : "ghost"} size="icon" className="max-md:hidden @max-[16rem]:hidden" aria-label={panel ? "Close panel" : "Open panel"} aria-pressed={Boolean(panel)}
          title="Diff, PR, activity, tasks and raw" onClick={() => setPanel(panel === "diff" ? "activity" : "diff")}><PanelRight/></Button>}
        {level === "project" && project && <Button variant="ghost" size="icon" className="max-md:hidden @max-[16rem]:hidden" aria-label={"Clear the " + project + " chat"} title="Clear chat"
          disabled={!ready || working} onClick={() => clearChat("")}><Eraser/></Button>}
        {level === "project" && project && <Button variant={shownPanel ? "secondary" : "ghost"} size="icon" className="@max-[16rem]:hidden" aria-label={shownPanel ? "Close tasks" : "Open tasks"} aria-pressed={Boolean(shownPanel)}
          title="Tasks and the plan" onClick={() => setProjectPanel(!projectPanel)}><ListTodo/></Button>}
        {(level === "project" || level === "thread") && project && <span className="order-2 md:@min-[16rem]:hidden"><SessionMenu node={{}} label={"Chat actions" + awayName} mark={awayMark} detailsAction={<>
          {phoneItems}
          {level === "project" && <DropdownMenuItem disabled={!ready || working} onSelect={() => clearChat("")}>Clear chat</DropdownMenuItem>}
        </>}/></span>}
      </header>
      {phoneTabs && <ProjectTabs project={project} level={level} tasks={viewCounts.tasks} navigate={navigate}/>}
      {/* Kept while a chat shows, so Back finds its groups and sessions as they were left. */}
      {!wide && (threadsView || phoneTabs || phoneChat) && <aside aria-label="Projects and threads" className={cn("min-h-0 flex-1 text-sidebar-foreground", !threadsView && "hidden")}><ThreadSidebar {...threadProps}/></aside>}
      {projectsView && <ProjectsPage data={threadProps.data} current={selected.current} ready={ready} disabled={working} navigate={navigate} openRepo={threadProps.openRepo}/>}
      {level === "project" && project && data.project === project && data.factoryStatus && <FactoryLine project={project} status={data.factoryStatus} disabled={!ready || working} open={setFactoryOpen}/>}
      {level === "thread" && <ThreadAgents thread={currentThread} agents={data.agents || []} now={now}
        open={session => openSession({ harness: session.split("#")[0], session })}/>}
      <div className={cn("flex flex-col gap-2 px-3 empty:hidden", composing && "min-h-0 flex-1 overflow-y-auto pb-3")}>
        {composing && <div className="mx-auto mt-auto w-full max-w-3xl px-1 pb-2">
          <h2 className="text-xl font-semibold">{startingIn ? "New agent in " + (startingIn.title || "Untitled") : "New thread"}</h2>
          <p className="text-sm text-muted-foreground">{startingIn ? "It joins the thread and works in its worktree." : "Describe the work; the first words become its title."}</p>
        </div>}
        {composing && <NewAgentComposer key={project + ":" + (data.startable || []).join(",")} project={project} projects={counted.projects || []} startable={data.startable || []} places={data.startPlaces || ["folder"]} startPlace={data.startPlace || "folder"} sandboxHarnesses={data.openshellHarnesses || []} noSandbox={data.noSandbox} sandboxDown={data.sandboxDown} hostStarts={data.hostStarts === true}
          startDefault={data.startDefault} codeModeDefault={data.codeModeDefault !== false} permissionDefaults={data.permissionDefaults} agents={data.agents} models={models} disabled={!ready} start={startSession} close={closeComposer}
          threads={openThreads} thread={startThread} setThread={setStartThread} open={openAddress} switchProject={switchProject} draft={composerDraft}/>}
        {level === "session" && selected.subagent && <div data-subagent-chat={selected.subagent} className="mx-auto mt-2 flex w-full min-w-0 max-w-3xl items-center gap-2 rounded-xl border border-dashed bg-muted/50 px-3 py-2 text-sm">
          <Button size="sm" variant="outline" className="shrink-0" aria-label={"Back to " + (sessionName || "session") + " chat"} onClick={leaveRun}><CornerLeftUp/>Back</Button>
          <h2 className="min-w-0 flex-1 font-medium" title={subagentRun?.description || selected.subagent}>
            <span className="block truncate">Subagent · {subagentRun ? subagentRun.kind || "agent" : selected.subagent}{subagentRun?.description && " · " + subagentRun.description}</span>
            {subagentRun && <span className="block truncate text-xs font-normal text-muted-foreground">{subagentLabel(subagentRun, now)}</span>}
          </h2>
        </div>}
        {(agent ? [agent] : level === "project" ? stalledTurns(data.agents) : []).map(item => <Fragment key={item.id}>
          {item.offlineReason && !item.online && <StallNotice agent={item} name={agent ? "" : agentName(item) || short(item.id)} busy={working} restart={() => action("wake", { target: item.id }, "Restart requested")}
            switchModel={() => setMoving(item.id)} check={() => action("check", { target: item.id }, "Checked")}/>}
          {item.moveFrom && moving === item.id && <MoveModel from={item.moveFrom} mode={item.runnerMode} models={models} busy={working} move={to => moveThread(item.id, to)} close={closeMove}/>}
        </Fragment>)}
        {agent?.login && !agent.offlineReason && <LoginNotice login={agent.login} next={"then try again." + (agent.runnerStatus ? " Your message is kept." : "")}>
          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" disabled={working} onClick={() => agent.runnerStatus ? action("wake", { target: agent.id }, "Trying again") : action("send", { target: agent.id, body: "Try again" }, "Trying again")}><RotateCw/>Try again</Button>
        </LoginNotice>}
        {agent?.wake?.status === "failed" ? <div className="mx-auto mt-2 w-full max-w-3xl">
          <Problem text={"Wake failed" + (agent.wake.detail ? " · " + agent.wake.detail : "")}>
            {!agent.online && <Button size="sm" variant="outline" className="max-md:min-h-11" disabled={working} onClick={() => action("wake", { target: selected.session }, "Wake requested")}>Retry wake</Button>}</Problem>
        </div> : agent?.wake?.status && <div className="mx-auto mt-2 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
          Wake · {agent.wake.status}{agent.wake.detail && " · " + agent.wake.detail}
        </div>}
        {selected.window && <div className="mx-auto mt-2 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">One schedule run · {new Date(selected.window.from).toLocaleString()} to {new Date(selected.window.to).toLocaleString()}</span>
          <Button size="sm" variant="outline" onClick={() => navigate({ project, level: "session", harness: selected.harness, session: selected.session, tab: "activity" })}>Show all</Button>
        </div>}
        {finding && !composing && <FoundBanner found={found} at={finding} latest={showLatest}/>}
        {cleared > 0 && !finding && !composing && <div data-chat-cleared className="mx-auto mt-2 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">Chat cleared · {new Date(cleared * 1000).toLocaleString()}</span>
          <Button size="sm" variant="outline" disabled={working} onClick={() => action("clear-history", { ...(level === "session" ? { session: selected.session } : {}), restore: true }, "Chat restored")}>Show earlier</Button>
        </div>}
        {loadError && <div className="mx-auto mt-2 w-full max-w-3xl">
          <Problem text={loadError}><Button size="sm" variant="outline" onClick={retry}><RotateCw/>Retry</Button></Problem>
        </div>}
        {!composing && <RunRequests requests={data.runRequests} now={now}/>}
        {!composing && <PreviewLinks previews={data.previews} now={now}/>}
      </div>
      {patterns && <div ref={keepScroll} data-keep-scroll={["teams", project, selected.pattern, selected.run, selected.edit].filter(Boolean).join(" ")} className="min-h-0 flex-1 overflow-y-auto">
        {ready ? <PatternsPage data={data} project={project} selected={selected} navigate={navigate} call={patternCall} disabled={working} models={models} stateText={address => <StateText state={agentStates.get(address) || "offline"}/>}/>
          : <p className="py-16 text-center text-sm text-muted-foreground">Loading teams…</p>}
      </div>}
      {!patterns && !composing && (tasksView ? <div key={project} ref={keepScroll} data-keep-in={"tasks " + project} className="contents"><TaskBoard {...boardProps} ViewMenu={wide ? undefined : TaskViewMenu} taskId={selected.task}/></div> : threadsView || projectsView || prsView ? null : <ChatContainerRoot key={inbox ? "inbox" : progressView ? "progress" : home ? "home" : listing ? "sessions" : compactions ? "history" : "conversation"} follow={feed && !finding} contextRef={stick} className="relative min-h-0 flex-1" onTouchStart={pullStart} onTouchMove={pullMove} onTouchEnd={pullEnd} onTouchCancel={() => pullTo(0)}>
        <ChatRuntimeProvider key={requested + ":" + (selected.subagent || "") + finding} entries={entries} operator={data.operator}>
        <ChatContainerContent key={requested + ":" + (selected.subagent || "") + finding} className="mx-auto w-full max-w-3xl gap-5 px-3 py-4">
          {!ready && (home || listing || compactions) && !loadError && <p className="py-16 text-center text-sm text-muted-foreground">{compactions ? "Loading history…" : "Loading sessions…"}</p>}
          {ready && (home || listing) && <>
            {home && data.unavailable?.length > 0 && <p role="alert" className="text-xs text-destructive">Unavailable: {data.unavailable.join(", ")}</p>}
            {overview && <UsageWarning usage={data.accountUsage} now={now}/>}
            {(overview || progressView) && <FleetTabs view={progressView ? "progress" : "home"} navigate={navigate}/>}
            {!inbox && !progressView && <SessionList waitingRow={overview && !wide} sessions={data.sessions} pending={data.sessionsPending} now={now} open={openCard} raw={openRaw} disabled={working} showProject={home} compact={home} waiting={home ? allDecisions : waitingHere}
              inactiveOpen={inactiveOpen} onInactiveToggle={rememberInactive}
              deadOpen={Boolean(views.get(memoryKey, {}).dead)} onDeadToggle={rememberDead}
              openAddress={(address, at) => openSession({ project: at, harness: peerOf(address), session: address })}
              empty={home ? "No sessions in any project yet." : "No sessions in " + project + " yet."}
              dispose={node => action("dispose", { project: node.project, target: node.id }, "Disposed")}
              openInbox={() => navigate({ level: "inbox" })}>
              {overview && <RecentThreads fleet={fleet} now={now} open={row => navigate({ project: row.project, level: "thread", thread: row.id })}
                {...(wide ? { filter: { on: unreadOnly, set: setUnreadOnly } } : {
                  filter: { on: false, set: () => showThreads(true) }, openAll: () => showThreads(false), search: !data.hosted && <MessageSearch icon now={now} navigate={navigate}/>,
                })}/>}
            </SessionList>}
            {/* One list: on Home PrFlow is a line with the open count and the PRs that can land now; the PRs page has them all. */}
            {overview && <PrFlow/>}
            {overview && data.projects.filter(item => item.paused).map(item =>
              <button key={item.id} type="button" className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm"
                onClick={() => navigate({ project: item.id, level: "project" })}>
                <span className="truncate">{item.id}</span><Badge variant="secondary">New work held</Badge>
              </button>)}
            {overview && <LandReviews landing={data.landing} openable={data.openable} disabled={working} onLand={() => action("land-reviews", { project: undefined }, "Landing reviews")}/>}
            {inbox && <DecisionQueue decisions={allDecisions} {...itemProps} seen={seenDecisions} markSeen={markDecisionSeen}/>}
            {overview && data.shipped?.length > 0 && <Shipped items={data.shipped}
              open={item => navigate({ project: item.project, level: "tasks", task: item.id })}
              markSeen={project => action("shipped-seen", { project }, "Marked seen")}/>}
            {overview && <PlanUsage usage={data.accountUsage} now={now}/>}
            {progressView && <ProgressFeed posts={data.progress || []} agents={data.sessions || []} now={now}/>}
          </>}
          {ready && compactions && <CompactionMap agents={data.agents || []} now={now}/>}
          {!home && !listing && !finding && !compactions && (!ready || (thread.length + live.length === 0 && queue.length === 0)) && <p className="py-16 text-center text-sm text-muted-foreground">
            {ready ? (level === "session" && selected.subagent ? "That subagent run is not in the recent activity." : ended ? "This session has ended, and the recent history holds none of its messages." : "No messages yet.") : loadError ? "" : watching ? "Loading project chat…" : "Loading conversation…"}</p>}
          {ready && !home && !listing && <ThreadPrimitive.Messages>
              {({ message }) => {
                const [entry] = getExternalStoreMessages(message) || [];
                if (!entry) return null;
                if (entry.activity) return entry.activity.type === "completion"
                  ? <CompletionRow row={{ ...entry.activity, seat: seatOf(data.agents, entry.activity.agent) }} when={at => ago(at, now)} open={openAddress}/>
                  : <ActivityRow row={entry.activity} when={at => ago(at, now)} now={now} goRun={goRun} openSession={openAddress} continued={entry.continued}/>;
                return <ChatMessage message={entry.message} operator={data.operator} me={account.user?.login} now={now} open={openAddress} disabled={!ready || working} taskLinks={taskLinks}
                  here={level === "session" ? selected.session : ""} continued={entry.continued}
                  detail={level === "session" ? "" : agentDetail(data.agents.find(agent => agent.id === entry.message.from))} name={entry.message.from === selected.session ? "" : shortName(data.agents.find(agent => agent.id === entry.message.from))}
                  act={payload => action("approve", payload, sentNotice(payload))} answer={(id, body) => action("reply", { question: id, body }, "Answer sent")}
                  skip={payload => action("skip", payload, "Skipped")} setMode={changeMode}
                  found={entry.message.id === finding ? showFound : undefined} stick={stick} replyFrom={finding ? undefined : target => setReplyTo(target)}/>;
              }}
            </ThreadPrimitive.Messages>}
          {ready && watching && !finding && live.map(row => <LiveRow key={row.id} row={{ ...row, seat: seatOf(data.agents, row.agent) }} open={openAddress}/>)}
          {ready && inline && !finding && !selected.subagent && <Working rows={rows} now={now} agents={data.agents}/>}
          <ChatContainerScrollAnchor/>
        </ChatContainerContent>
        </ChatRuntimeProvider>
        <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 z-20 flex justify-center", pullSide === "top" ? "top-0" : "bottom-0")} style={{ transform: `translateY(${pullSide === "top" ? Math.min(pull, PULL_MAX_PX) - 44 : 44 - Math.min(pull, PULL_MAX_PX)}px)`, opacity: pull ? 1 : 0 }}>
          <span data-pull={pull >= PULL_THRESHOLD_PX ? "ready" : "pulling"} className={cn("grid size-9 place-items-center rounded-full bg-card text-muted-foreground shadow-raised", pull >= PULL_THRESHOLD_PX && "text-foreground")}>
            <RotateCw className="size-4" style={{ transform: `rotate(${pull * 4}deg)` }}/></span>
        </div>
        <div hidden={Boolean(finding)} className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <ScrollButton className="pointer-events-auto shadow-raised" aria-label="Scroll to newest"/>
        </div>
      </ChatContainerRoot>)}
      {prsView && !patterns && !composing && <div ref={keepScroll} data-keep-scroll={"prs " + (selected.project || "")} className="min-h-0 flex-1 overflow-y-auto px-3 py-3"><PrFlow/></div>}
      {noticeIn === "main" && actionNotice}
      {!composing && queue.length > 0 && <section aria-label="Queued messages" className="mx-auto w-full max-w-3xl border-t bg-background">
        <h2 className="px-3 py-1 text-xs font-medium text-muted-foreground">Queued messages ({queue.length})</h2>
        <ul className="max-h-48 overflow-y-auto">
          {queue.map(message => <QueueRow key={project + ":" + message.id} message={message} disabled={working || Boolean(message.by && message.by !== account.user?.login)}
            change={(item, queueAction, body) => action("queue", { target: item.to, id: item.id, queueAction, body },
              { edit: "Queue updated", cancel: "Message canceled", steer: "Sending now" }[queueAction])}/>)}
        </ul>
      </section>}
      {!home && !listing && !patterns && !threadsView && !tasksView && !prsView && !composing && <ChatRuntimeProvider key={requested + ":" + composeTask} entries={NO_ENTRIES} operator={data.operator} onSend={body => sendBridgeRef.current?.(body)}>
        <Composer sendBridgeRef={sendBridgeRef} conversation={conversationKey(project, composeTask ? "#" + composeTask : level === "session" ? selected.session : level === "thread" ? "thread:" + selected.thread : "")} initialDraft={composeTask ? `#${composeTask} ` : ""} disabled={!ready || working || missing} agents={data.agents} harnesses={data.harnesses} teams={data.teams} startable={data.startable} models={models} now={now} harness={level === "session" && agent?.peer || ""}
        placeholder={placeholder} routing={routing} urgentable replying={replyTo} cancelReply={() => setReplyTo(null)}
        onSend={async (body, urgent, command, sendAnyway, image) => {
          // Project chat never runs commands: a leading / there is ordinary chat.
          if (command && level === "session" && selected.session) return runCommand(body);
          const composeHash = composeTask && location.hash;
          // An image waits for the server's copy, which carries its URL.
          const echo = image ? null : pendingSend(data.messages, { id: "pending:" + ++pendingCount.current, view: requested, operator: data.operator, to: target, body, time: Date.now() / 1000, quote: replyTo });
          const drop = () => setPending(list => list.filter(item => item !== echo));
          if (echo) { setPending(list => [...list, echo]); requestAnimationFrame(() => stick.current?.scrollToBottom()); }
          // In the open thread view the post goes to the thread channel (docs/threads.md "Thread channels").
          const sent = await action("send", { target, body, ...(channelThread ? { thread: channelThread.id, channel: true } : {}), ...(sendAnyway ? { sendAnyway: true } : {}), ...(urgent ? { urgent: true } : {}), ...(replyTo ? { replyTo: replyTo.id, quote: { sender: replyTo.sender, body: replyTo.body } } : {}) }, "Sent", image);
          if (sent === true) setTimeout(drop, PENDING_MS); else drop();
          if (sent === true && requested === route.current) {
            setReplyTo(null); stick.current?.scrollToBottom();
            if (finding) showLatest();
            if (composeHash && location.hash === composeHash) navigate({ project, level: "project" });
          }
          return sent;
        }}/>
      </ChatRuntimeProvider>}
    </main>
    {shownPanel && <SessionPanel wide={wide} tab={shownPanel} setTab={level === "session" ? setPanel : () => {}} close={closePanel} project={project} thread={currentThread} session={selected.session} diffRevision={panelDiffRevision}
      agent={{ name: sessionName, send: (body, sendAnyway) => action("send", { target: selected.session, body, literal: true, ...(sendAnyway ? { sendAnyway } : {}) }, "Notes sent") }}
      tabs={level === "session" ? undefined : ["tasks"]} notice={noticeIn === "panel" && actionNotice} tasks={<TaskBoard key={"panel:" + project} {...boardProps} taskId=""/>}
      activity={ready ? <SubagentList rows={rows} session={selected.session} run={selected.run} when={at => ago(at, now)} now={now}
        childRuns={(agent?.subagents || []).filter(run => run.child)} agents={data.agents} openChild={child => openSession({ harness: child.kind, session: child.id })}
        back={() => navigate({ ...selected, project, tab: "subagents", run: "" })}
        pick={run => navigate({ ...selected, project, tab: "subagents", run })}/> : <p className="py-8 text-center text-sm text-muted-foreground">Loading activity…</p>}
      raw={rawRows.length ? <ul className="flex flex-col gap-3">{rawRows.map(row => <li key={row.id}><ActivityRow row={row} when={at => ago(at, now)} now={now} goRun={goRun}/></li>)}</ul>
        : <p className="py-8 text-center text-sm text-muted-foreground">{ready ? "No activity yet." : "Loading activity…"}</p>}/>}
  </div>
    {phoneChat ? <div ref={appMenuRef} className="sr-only"><SidebarMenu {...threadProps} openAlerts={() => alertsBy(chatMenu)} opener={chatMenu}/><AfkToggle {...awayProps} open={awayOpen} onOpenChange={setAwayOpen} opener={chatMenu} concealed/></div> : null}
    {!wide && <div ref={barRef} className="contents"><PhoneNav sidebar={threadProps} chat={phoneChat}/></div>}
    {/* One bell stays mounted on every phone screen: it answers a tapped notification. */}
    {!wide && <div className="sr-only"><NotifyToggle {...alertProps} open={alertsOpen} onOpenChange={setAlertsOpen} opener={() => alertsOpener.current()}/></div>}
  </div></SurfaceContext.Provider>;
}
