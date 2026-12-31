"use client";
// The phone's Factory page: what the factory needs from the operator, what it builds now, what stopped, what is next and what landed.
// State and limits come from /api/factory-status, sections from /api/factory-home (lib/factory-home.ts); settings reuse FactoryControl.
import { useEffect, useState, type ReactNode } from "react";
import { Settings2 } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { selectionHash } from "@/lib/selection.js";
import { ago } from "@/lib/age";
import { groupBoard } from "@/lib/factory-groups";
import { stoppedNote } from "@/lib/task-board";
import { ownerStatesOf } from "@/lib/session-state";
import type { Agent } from "@/lib/thread-groups";
import { askFactory, FactoryControl, type FactoryStatus } from "./factory-control";
import { agentLabel } from "./thread-agent-line";
import type { BoardTask, FactoryHome, Landed, NeedsYou } from "../../lib/factory-home.ts";

type Loaded = { status: FactoryStatus; home: FactoryHome };
type View = { kind: "loading" } | { kind: "none"; error: string } | { kind: "failed"; error: string } | { kind: "ready"; data: Loaded };
type Home = { ok: true; home: FactoryHome } | { ok: false; none: boolean; error: string };

const MINUTE_MS = 60_000;
const QUIET = "py-16 text-center text-sm text-muted-foreground";
const CARD = "rounded-xl bg-card p-3 text-card-foreground ring-1 ring-foreground/10";
const LINK = "inline-flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-accent focus-visible:outline-2 disabled:opacity-50";
const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";
const STEPS = ["Build", "Check", "Review", "Land"];
// The step a task is at: a build is in Build, a review has built and checked, so Review is the step in progress.
const CURRENT: Record<"build" | "review", number> = { build: 0, review: 2 };

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : word + "s"}`;
const taskHref = (project: string, id: string) => "#" + selectionHash({ level: "tasks", project, task: id });
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The project's factory status and Factory page sections; 403 or 404 for the sections means the project has no factory. */
export async function loadFactory(project: string, request: typeof fetch = fetch): Promise<View> {
  const [status, home] = await Promise.all([askFactory(project), homeOf(project, request)]);
  if (!home.ok) return home.none ? { kind: "none", error: home.error } : { kind: "failed", error: home.error };
  if (!status.ok) return { kind: "failed", error: status.error };
  return { kind: "ready", data: { status: status.status, home: home.home } };
}

async function homeOf(project: string, request: typeof fetch): Promise<Home> {
  try {
    const response = await request("/api/factory-home?project=" + encodeURIComponent(project), { cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (response.ok) return { ok: true, home: body as FactoryHome };
    return { ok: false, none: response.status === 403 || response.status === 404, error: body.error || "HTTP " + response.status };
  } catch {
    return { ok: false, none: false, error: "the UI server did not answer" };
  }
}

function Section({ title, count, link, children }: { title: string; count?: number; link?: { href: string; label: string }; children: ReactNode }) {
  return <section className="mt-5 first:mt-0" aria-label={title}>
    <h2 className="mb-2 flex items-baseline justify-between text-xs font-medium text-muted-foreground">
      <span>{title}{count !== undefined && <span className="ml-1.5 tabular-nums text-foreground">{count}</span>}</span>
      {link && <a href={link.href} className="font-medium text-primary hover:underline">{link.label}</a>}
    </h2>
    {children}
  </section>;
}

function Steps({ step }: { step: "build" | "review" }) {
  const current = CURRENT[step];
  return <ol className="mt-3 flex gap-1 text-[0.6875rem] text-muted-foreground">
    {STEPS.map((name, index) => <li key={name} aria-current={index === current ? "step" : undefined} className={cn("flex-1 before:mb-1 before:block before:h-1 before:rounded-sm before:bg-muted",
      index < current && "before:bg-primary/50", index === current && "font-semibold text-foreground before:bg-live")}>{name}</li>)}
  </ol>;
}

function NeedCard({ project, item }: { project: string; item: NeedsYou }) {
  return <article className={cn(CARD, "ring-primary")}>
    <h3 className="font-semibold">{item.title}</h3>
    <p className="mt-0.5 text-sm text-muted-foreground">{item.question}</p>
    <p className="mt-1 text-xs text-muted-foreground">Answers: {item.options.join(" · ")}</p>
    <a href={taskHref(project, item.id)} className={cn(LINK, "mt-2 w-full")}>Answer in Tasks</a>
  </article>;
}

function WorkingCard({ item, owner, now }: { item: BoardTask; owner: string; now: number }) {
  return <article className={CARD}>
    <h3 className="font-semibold">{item.title}</h3>
    <p className="mt-0.5 text-sm text-muted-foreground">{[owner, item.activity || "no progress yet", "updated " + ago(item.at, now)].join(" · ")}</p>
    <Steps step={item.status === "review" ? "review" : "build"}/>
  </article>;
}

function StoppedCard({ project, item, note }: { project: string; item: BoardTask; note: string }) {
  return <article className={CARD}>
    <h3 className="font-semibold">{item.title}</h3>
    <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>
    {item.activity && <p className="text-sm text-muted-foreground">{item.activity}</p>}
    <a href={taskHref(project, item.id)} className={cn(LINK, "mt-2 w-full")}>Open in Tasks</a>
  </article>;
}

function LandedRow({ item }: { item: Landed }) {
  return <li className="flex items-center gap-3 border-b py-2.5 text-sm last:border-b-0">
    <span className="min-w-0 flex-1 truncate">{item.title}</span>
    <time dateTime={new Date(item.at).toISOString()} className="shrink-0 text-xs tabular-nums text-muted-foreground">{clock(item.at)}</time>
  </li>;
}

/** The phone's Factory page for one project; agents and now are the snapshot's sessions and clock, as the Tasks page reads them. */
export function FactoryPage({ project, agents = [], now, load = loadFactory }: { project: string; agents?: Agent[]; now: number; load?: typeof loadFactory }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!project) return;
    let alive = true;
    setView({ kind: "loading" });
    void load(project).then(next => { if (alive) setView(next); });
    return () => { alive = false; };
  }, [load, project, attempt]);
  if (!project) return <p className={QUIET}>Pick a project to see its factory.</p>;
  if (view.kind === "loading") return <p className={QUIET}>Loading factory…</p>;
  if (view.kind === "none") return <p className={QUIET}>This project has no factory. {view.error}</p>;
  if (view.kind === "failed") return <div className="space-y-3 py-16 text-center">
    <p role="alert" className="text-sm text-destructive">Could not load the factory: {view.error}</p>
    <button type="button" onClick={() => setAttempt(n => n + 1)} className={LINK}>Try again</button>
  </div>;
  const { status, home } = view.data;
  const off = status.state === "off";
  const running = status.state === "running" || status.state === "scheduled";
  const tick = status.tick && "everyMs" in status.tick ? `checks for work every ${Math.round(status.tick.everyMs / MINUTE_MS)} min` : "";
  const owners = ownerStatesOf(agents, now);
  const { working, stopped } = groupBoard(home.board, owners);
  const nameOf = (address: string) => {
    const agent = agents.find(item => item.id === address);
    return agent ? agentLabel(agent.id, agent.model) : address ? agentLabel(address) : "No agent";
  };
  const headline = off ? "Factory is off" : status.state === "draining" ? "Factory is pausing" : working.length ? `Working on ${plural(working.length, "task")}` : "Factory is on";
  const subline = off ? `${plural(home.ready, "task")} ${home.ready === 1 ? "is" : "are"} ready to build`
    : [`${home.landedToday.length} landed today`, tick].filter(Boolean).join(" · ");
  const change = async (state: "running" | "draining") => {
    setBusy(true);
    setMessage("");
    const result = await askFactory(project, { state });
    setBusy(false);
    if (result.ok) setView(last => last.kind === "ready" ? { kind: "ready", data: { ...last.data, status: result.status } } : last);
    else setMessage("Not saved: " + result.error);
  };
  const closeSheet = (open: boolean) => {
    setSheet(open);
    // A change made in the sheet shows on the page once it closes.
    if (!open) void load(project).then(next => setView(next));
  };
  return <div className="mx-auto w-full max-w-md">
    <div className="flex justify-end">
      <button type="button" onClick={() => setSheet(true)} aria-label={`Factory settings for ${project}`} className={cn(LINK, "border-0 px-2")}><Settings2 aria-hidden className="size-4"/>Settings</button>
    </div>
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-semibold">{headline}</h2>
        <p className="text-sm text-muted-foreground">{subline}</p>
      </div>
      {running
        ? <button type="button" disabled={busy} onClick={() => change("draining")} className={LINK}>Pause</button>
        : <button type="button" disabled={busy} onClick={() => change("running")} className={cn(LINK, SOLID)}>Start</button>}
    </div>
    {message && <p role="alert" className="mt-2 text-sm text-destructive">{message}</p>}
    {home.needsYou.length > 0 && <Section title="Needs you" count={home.needsYou.length}>
      <div className="space-y-2">{home.needsYou.map(item => <NeedCard key={item.id} project={project} item={item}/>)}</div>
    </Section>}
    {working.length > 0 && <Section title="Working now" count={working.length}>
      <div className="space-y-2">{working.map(item => <WorkingCard key={item.id} item={item} owner={nameOf(item.owner)} now={now}/>)}</div>
    </Section>}
    {stopped.length > 0 && <Section title="Stopped" count={stopped.length}>
      <div className="space-y-2">{stopped.map(item => <StoppedCard key={item.id} project={project} item={item} note={stoppedNote(item, owners, now)}/>)}</div>
    </Section>}
    <Section title="Up next" link={{ href: "#" + selectionHash({ level: "tasks", project }), label: "See all" }}>
      {home.upNext.length
        ? <ol className="divide-y">{home.upNext.map((item, index) => <li key={item.id}><a href={taskHref(project, item.id)} className="flex min-h-11 items-center gap-3 text-sm">
          <span className="w-4 shrink-0 text-xs tabular-nums text-muted-foreground">{index + 1}</span><span className="min-w-0 truncate">{item.title}</span></a></li>)}</ol>
        : <p className="text-sm text-muted-foreground">No task is ready to build.</p>}
    </Section>
    {home.landedToday.length > 0 && <Section title="Landed today" count={home.landedToday.length}>
      <ul>{home.landedToday.map(item => <LandedRow key={item.id + item.at} item={item}/>)}</ul>
    </Section>}
    <Section title="Last 7 days">
      <div className={CARD}><p className="font-semibold">{home.landedWeek} landed</p></div>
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
