"use client";
// The phone's Factory page: what the factory needs from the operator, what it builds now, what stopped, what is next and what landed.
// State and limits come from /api/factory-status, sections from /api/factory-home (lib/factory-home.ts); settings reuse FactoryControl.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Settings2 } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { SurfaceContext } from "@/components/a2ui/surface";
import { taskKey } from "@/lib/answers";
import { cn } from "@/lib/utils";
import { selectionHash } from "@/lib/selection.js";
import { ago } from "@/lib/age";
import { groupBoard, splitStopped } from "@/lib/factory-groups";
import { stoppedNote } from "@/lib/task-board";
import { ownerStatesOf } from "@/lib/session-state";
import type { Agent } from "@/lib/thread-groups";
import { askFactory, FactoryControl, RESTARTING, SAVED, useTell, type FactoryStatus } from "./factory-control";
import { agentLabel } from "./thread-agent-line";
import type { Sent } from "./answer-line";
import { TaskQuestionCard } from "./tasks";
import type { BoardTask, FactoryHome, Landed, StepName } from "../../lib/factory-home";

type Loaded = { status: FactoryStatus; home: FactoryHome & { started: boolean } };
type View = { kind: "loading" } | { kind: "none"; text: string } | { kind: "failed" } | { kind: "ready"; data: Loaded };
type Home = { ok: true; home: FactoryHome & { started: boolean } } | { ok: false; code: number };

const MINUTE_MS = 60_000;
// How soon the open page reads again while the server reads a newer PR list.
const REFRESHING_MS = 3_000;
const QUIET = "py-16 text-center text-sm text-muted-foreground";
const CARD = "rounded-xl bg-card p-4 text-card-foreground max-md:py-3 shadow-surface";
const LINK = "inline-flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-accent focus-visible:outline-2 disabled:opacity-50";
const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";
const STEPS: { step: StepName; label: string }[] = [{ step: "build", label: "Build" }, { step: "check", label: "Check" }, { step: "review", label: "Review" }, { step: "land", label: "Land" }];

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : word + "s"}`;
const taskHref = (project: string, id: string) => "#" + selectionHash({ level: "tasks", project, task: id });
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// The sentences for the two cases with no factory; the server's own error text is not shown.
const HOSTED = "The factory is not available on a hosted server.";
const UNKNOWN = "This project is not set up on this machine.";

/** The project's factory status and Factory page sections; 403 (hosted) and 404 (unknown project) show a plain sentence. */
export async function loadFactory(project: string, request: typeof fetch = fetch): Promise<View> {
  const [status, home] = await Promise.all([askFactory(project), homeOf(project, request)]);
  if (!home.ok) return home.code === 403 ? { kind: "none", text: HOSTED } : home.code === 404 ? { kind: "none", text: UNKNOWN } : { kind: "failed" };
  if (!status.ok) return { kind: "failed" };
  return { kind: "ready", data: { status: status.status, home: home.home } };
}

async function homeOf(project: string, request: typeof fetch): Promise<Home> {
  try {
    const response = await request("/api/factory-home?project=" + encodeURIComponent(project), { cache: "no-store" });
    if (response.ok) return { ok: true, home: await response.json() };
    return { ok: false, code: response.status };
  } catch {
    return { ok: false, code: 0 };
  }
}

function Section({ title, count, link, children }: { title: string; count?: number; link?: { href: string; label: string; name?: string }; children: ReactNode }) {
  return <section className="mt-9 first:mt-0 max-md:mt-6" aria-label={title}>
    <div className="mb-3 flex items-baseline justify-between text-sm max-md:mb-2">
      <h2 className="text-lg font-bold" aria-label={count === undefined ? undefined : `${title}, ${count}`}>{title}{count !== undefined && <span className="ml-2 font-medium tabular-nums text-muted-foreground">{count}</span>}</h2>
      {link && <a href={link.href} aria-label={link.name} className="relative font-medium underline underline-offset-4 after:absolute after:-inset-3 hover:no-underline">{link.label}</a>}
    </div>
    {children}
  </section>;
}

// What failed and when, if that is known: a failure of days ago must not read as today's.
const failureText = (item: BoardTask, now: number) => item.failure ? [item.failure, item.failedAt ? ago(item.failedAt, now) : ""].filter(Boolean).join(", ") : "";
const LANDED_FROM = { tasks: "Tasks only; merged PRs are not read yet", capped: "At least this many; the list of merged PRs was full" };

/** The four-step bar; the current step is aria-current, and a failed one turns red beside the card's own words. */
function Steps({ item }: { item: BoardTask }) {
  const at = STEPS.findIndex(({ step }) => step === (item.step ?? (item.status === "review" ? "review" : "build")));
  const current = item.resting ? -1 : at;
  const isDone = (step: StepName, index: number) => (item.done ? item.done.includes(step) : index < at);
  const live = item.failure ? "before:bg-destructive" : "before:bg-live";
  return <ol aria-label="Steps" className="mt-3 flex gap-1 text-xs text-muted-foreground">
    {STEPS.map(({ step, label }, index) => <li key={step} aria-current={index === current ? "step" : undefined} className={cn("flex-1 before:mb-1.5 before:block before:h-2 before:rounded-full before:bg-foreground/15",
      isDone(step, index) && "before:bg-ring", index === current && cn("font-semibold text-foreground", live))}>{label}{isDone(step, index) && <span className="sr-only">, done</span>}</li>)}
  </ol>;
}

// A line whose writer may be gone says when it was said, never that it holds now.
const ageText = (item: BoardTask, now: number) => item.aged && item.doing ? "said " + ago(item.doingAt, now) : "updated " + ago(Math.max(item.doingAt ?? 0, item.at), now);

export function WorkingCard({ item, owner, now, children }: { item: BoardTask; owner: string; now: number; children?: ReactNode }) {
  return <article className={CARD}>
    <h3 className="text-base font-semibold">{item.title}</h3>
    <p className="mt-0.5 text-sm text-muted-foreground">{[owner, failureText(item, now) || item.doing || item.activity || "no progress yet", ageText(item, now)].join(" · ")}</p>
    <Steps item={item}/>
    {children}
  </article>;
}

function FailedCard({ project, item, note, now }: { project: string; item: BoardTask; note: string; now: number }) {
  return <article className="py-4 max-md:py-3">
    <h3 className="text-base font-semibold">{item.title}</h3>
    <p className="mt-0.5 text-sm text-muted-foreground">{[failureText(item, now), note].join(" · ")}</p>
    <Steps item={item}/>
    <a href={taskHref(project, item.id)} className={cn(LINK, "mt-3 w-full")}>Open in Tasks</a>
  </article>;
}

function StoppedRow({ project, item, note, now }: { project: string; item: BoardTask; note: string; now: number }) {
  const why = failureText(item, now) || (item.status === "blocked" ? "Blocked" : "");
  return <li><a href={taskHref(project, item.id)} className="flex min-h-11 flex-col justify-center py-2 text-sm">
    <span className="truncate">{item.title}</span>
    <span className="truncate text-xs text-muted-foreground">{[why, note].filter(Boolean).join(" · ")}</span>
  </a></li>;
}

function LandedRow({ item }: { item: Landed }) {
  return <li className="flex items-center gap-3 border-b py-2.5 text-sm last:border-b-0">
    <span className="min-w-0 flex-1 truncate">{item.title}</span>
    <time dateTime={new Date(item.at).toISOString()} className="shrink-0 text-xs tabular-nums text-muted-foreground">{clock(item.at)}</time>
  </li>;
}

type TaskRow = { id: string; status: string; owner?: string; updated?: number };
type Action = (path: string, payload: Record<string, unknown>, fallback: string) => Promise<void>;

/** The phone's Factory page for one project; agents and now are the snapshot's sessions and clock, as the Tasks page reads them. */
export function FactoryPage({ project, tasks = [], agents = [], now, action, openTask, load = loadFactory }: {
  project: string; tasks?: (TaskRow & Record<string, unknown>)[]; agents?: Agent[]; now: number; action: Action; openTask: (project: string, id: string) => void; load?: typeof loadFactory;
}) {
  const { answerOf } = useContext(SurfaceContext) as { answerOf?: (id: string) => Sent | undefined };
  const askedAt = (id: string) => (tasks.find(task => task.id === id) as { question?: { at?: number } } | undefined)?.question?.at;
  const sentTo = (id: string) => answerOf?.(taskKey(project, id, askedAt(id)));
  const [view, setView] = useState<View>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: "", failed: false });
  const [waiting, setWaiting] = useState(false);
  const tell = useTell(project);
  const [sheet, setSheet] = useState(false);
  const [stale, setStale] = useState(false);
  const [settled, setSettled] = useState({ refreshing: false });
  const latest = useRef(0);
  const hasContent = useRef(false);
  // A newer request, or a project change, makes an older answer stale; the stale answer is dropped.
  const refresh = useCallback(() => {
    const mine = ++latest.current;
    void load(project).then(next => {
      if (mine !== latest.current) return;
      setSettled({ refreshing: next.kind === "ready" && next.data.home.refreshing === true });
      if (next.kind === "ready") hasContent.current = true;
      // A failed refresh keeps the last content on screen and says so.
      if (next.kind !== "ready" && hasContent.current) { setStale(true); return; }
      setStale(false);
      setView(next);
    });
  }, [load, project]);
  // The page follows the project's tasks and sessions: a change to either reloads the factory's sections.
  const version = useMemo(() => JSON.stringify([tasks.map(task => [task.id, task.status, task.owner, task.updated]), agents.map(agent => [agent.id, agent.model])]), [tasks, agents]);
  useEffect(() => {
    if (!project) return;
    refresh();
    return () => { latest.current++; };
  }, [refresh, project, attempt, version]);
  // A visible page reads again each minute, sooner while a newer PR list is on its way; a hidden one waits until it shows.
  useEffect(() => {
    if (!project) return;
    let due = false;
    const read = () => { if (due && document.visibilityState !== "hidden") { due = false; refresh(); } };
    const timer = setTimeout(() => { due = true; read(); }, settled.refreshing ? REFRESHING_MS : MINUTE_MS);
    document.addEventListener("visibilitychange", read);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", read); };
  }, [refresh, project, settled]);
  if (!project) return <p className={QUIET}>Pick a project to see its factory.</p>;
  if (view.kind === "loading") return <p className={QUIET}>Loading factory…</p>;
  if (view.kind === "none") return <p className={QUIET}>{view.text}</p>;
  if (view.kind === "failed") return <div className="space-y-3 py-16 text-center">
    <p role="alert" className="text-sm text-destructive">Could not load the factory. Check the connection and try again.</p>
    <button type="button" onClick={() => setAttempt(n => n + 1)} className={LINK}>Try again</button>
  </div>;
  const { status, home } = view.data;
  const off = status.state === "off";
  const running = status.state === "running" || status.state === "scheduled";
  const tick = status.tick && "everyMs" in status.tick ? `checks for work every ${Math.round(status.tick.everyMs / MINUTE_MS)} min` : "";
  const owners = ownerStatesOf(agents, now);
  const { working, stopped } = groupBoard(home.board, owners);
  const { failed, rest } = splitStopped(stopped, now);
  const allTasks = "#" + selectionHash({ level: "tasks", project });
  const nameOf = (address: string) => {
    const agent = agents.find(item => item.id === address);
    return agent ? agentLabel(agent.id, agent.model) : address ? agentLabel(address) : "No agent";
  };
  const headline = off && !home.started ? "Factory has not been started" : off ? "Factory is off" : status.state === "draining" ? "Factory is pausing" : working.length ? `Working on ${plural(working.length, "task")}` : "Factory is on";
  const subline = off ? `${plural(home.ready, "task")} ${home.ready === 1 ? "is" : "are"} ready to build${home.started ? "" : ". Start it to build them"}`
    : [`${home.landedToday.length} landed today`, tick].filter(Boolean).join(" · ");
  const change = async (state: "running" | "draining") => {
    setBusy(true);
    setMessage({ text: "", failed: false });
    const result = await askFactory(project, { state }, fetch, () => setWaiting(true));
    setBusy(false);
    setWaiting(false);
    if (result.ok) setView(last => last.kind === "ready" ? { kind: "ready", data: { ...last.data, status: result.status } } : last);
    const text = result.ok ? SAVED : "Not saved: " + result.error;
    tell(text, !result.ok, () => setMessage({ text, failed: !result.ok }));
    // A restart failed the page's last read too, so its warning goes with the next one.
    if (result.ok && stale) refresh();
  };
  const closeSheet = (open: boolean) => {
    setSheet(open);
    // A change made in the sheet shows on the page once it closes.
    if (!open) refresh();
  };
  return <div className="mx-auto w-full max-w-md">
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-bold">{headline}</h2>
        <p className="text-sm text-muted-foreground">{subline}</p>
      </div>
      {running
        ? <button type="button" disabled={busy} onClick={() => change("draining")} className={LINK}>{waiting ? RESTARTING : "Pause"}</button>
        : <button type="button" disabled={busy} onClick={() => change("running")} className={cn(LINK, SOLID)}>{waiting ? RESTARTING : "Start"}</button>}
      <button type="button" onClick={() => setSheet(true)} aria-label={`Factory settings for ${project}`} title="Settings" className={cn(LINK, "size-11 shrink-0 px-0")}>
        <Settings2 aria-hidden className="size-5"/>
      </button>
    </div>
    {stale && <p role="status" className="mt-2 text-sm text-muted-foreground">Could not refresh the factory. Showing the last loaded state.</p>}
    <div role="status" className="text-sm">{message.text && <p role={message.failed ? "alert" : undefined} className={cn("mt-2", message.failed && "text-destructive")}>{message.text}</p>}</div>
    {home.needsYou.length > 0 && <Section title="Needs you" count={home.needsYou.filter(item => !sentTo(item.id)?.done).length}>
      {/* The Decisions page's question card and answer action: the same safeguards and no second answer path. */}
      <div className="space-y-3">{home.needsYou.map(item => {
        const task = { id: item.id, title: item.title, question: { text: item.question, options: item.options } };
        return <div key={item.id}>
          <ul><TaskQuestionCard task={task} asked={null} fullId={false} sent={sentTo(item.id)} compose={(id: string) => openTask(project, id)}
            decide={(id: string, answer: string) => action("decide", { project, id, answer, asked: askedAt(id) }, "Answer sent")}
            skip={(id: string) => action("skip", { project, taskId: id, asked: askedAt(id) }, "Skipped")}/></ul>
          <a href={taskHref(project, item.id)} className="mt-1 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 hover:no-underline">See the changes</a>
        </div>;
      })}</div>
    </Section>}
    {working.length > 0 && <Section title="Working now" count={working.length}>
      <div className="space-y-2">{working.map(item => <WorkingCard key={item.id} item={item} owner={nameOf(item.owner)} now={now}/>)}</div>
    </Section>}
    {failed.count > 0 && <Section title="Failed in the last day" count={failed.count} link={failed.count > failed.shown.length ? { href: allTasks, label: "See all", name: "See all failed tasks" } : undefined}>
      <div className="divide-y border-y">{failed.shown.map((item: BoardTask) => <FailedCard key={item.id} project={project} item={item} note={stoppedNote(item, owners, now)} now={now}/>)}</div>
    </Section>}
    <Section title="Up next" link={{ href: allTasks, label: "See all" }}>
      {home.upNext.length
        ? <ol className="divide-y border-y">{home.upNext.map((item, index) => <li key={item.id}><a href={taskHref(project, item.id)} className="flex min-h-12 items-center gap-3 text-sm">
          <span className="w-4 shrink-0 text-xs tabular-nums text-muted-foreground">{index + 1}</span><span className="min-w-0 truncate">{item.title}</span></a></li>)}</ol>
        : <p className="text-sm text-muted-foreground">No task is ready to build.</p>}
    </Section>
    {home.landedToday.length > 0 && <Section title="Landed today" count={home.landedToday.length}>
      <ul className="border-y">{home.landedToday.map(item => <LandedRow key={item.id + item.at} item={item}/>)}</ul>
    </Section>}
    {rest.count > 0 && <Section title="Stopped" count={rest.count} link={{ href: allTasks, label: "See all", name: "See all stopped tasks" }}>
      <ul className="divide-y border-y">{rest.shown.map((item: BoardTask) => <StoppedRow key={item.id} project={project} item={item} note={stoppedNote(item, owners, now)} now={now}/>)}</ul>
    </Section>}
    <Section title="Last 7 days">
      <div className="border-t pt-3"><p className="text-base font-semibold">{home.landedWeek}{home.landedFrom === "capped" ? "+" : ""} landed</p>
        {home.landedFrom && <p className="text-sm text-muted-foreground">{LANDED_FROM[home.landedFrom]}</p>}</div>
    </Section>
    <Sheet open={sheet} onOpenChange={closeSheet}>
      <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto p-0">
        <div className="px-4 pt-4"><SheetTitle className="break-all">Factory in {project}</SheetTitle>
        <SheetDescription>When it starts work, and how much</SheetDescription></div>
        <div className="pt-3">{sheet && <FactoryControl key={project} project={project}/>}</div>
      </SheetContent>
    </Sheet>
  </div>;
}
