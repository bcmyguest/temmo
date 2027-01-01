"use client";
// The factory control: the button that names a project's state, its status line, and the sheet that sets the state, the
// window and the daily ceiling. States and enforcement live in lib/factory-switch.ts.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CalendarClock, CircleOff, Hourglass, Minus, Play, Plus } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxGroup } from "@ui-sdk/react/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/react/number-input";
import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { DAYS, DAY_NAMES, FACTORY_STATES, askServer, factoryWord, nextTickText, saveLimits, stateLabel, statusParts } from "@/lib/factory-state";

export type FactoryName = "off" | "draining" | "running" | "scheduled";
export type FactoryPlan = { timeZone: string; window: { days: number[]; start: string; end: string } | null; runsPerDay: number | null };
/** A project row's share of the state; the selected project and the sheet carry the rest. */
export type FactoryBrief = { state: FactoryName; held: boolean };
export type FactoryStatus = FactoryBrief & {
  starts: boolean; problem?: string; runs: { inFlight: number; cap: number }; lanes: number;
  tick?: { at: number; everyMs: number } | { problem: string };
  today: { runs: number; ceiling: number | null; resetsAt: number }; plan: FactoryPlan | null; timeZone: string; changesAt?: number | null;
};
export type FactoryChange = { state?: FactoryName; plan?: FactoryPlan; held?: boolean };
/** The machine-wide limits the sheet edits; null goes back to the default. */
export type LimitChange = { factoryRuns?: number | null; lanes?: number | null };
type Save = (change: FactoryChange, limits?: LimitChange) => Promise<boolean>;
/** How the last save went, and which part of the sheet it came from. */
type Told = { from: "state" | "limits"; text: string; failed?: boolean };
type Saved = { ok: true; status: FactoryStatus } | { ok: false; error: string };

const ICONS = { off: CircleOff, draining: Hourglass, running: Play, scheduled: CalendarClock };
const BUTTON = "inline-flex min-h-9 items-center justify-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11";
const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";
const INPUT = "min-h-9 min-w-0 rounded-md border bg-background px-2 text-sm max-md:min-h-11";
const MINUTE_MS = 60_000;
// The runner needs a moment past the tick to schedule the next one; the cap keeps the delay within what setTimeout holds.
const TICK_GRACE_MS = 5_000;
const REFRESH_MAX_MS = 60 * MINUTE_MS;
// CONCURRENCY_DEFAULTS in lib/concurrency.ts.
const DEFAULT_CAP = 1;
const DEFAULT_LANES = 3;
const STEP = "grid size-9 shrink-0 place-items-center rounded-md hover:bg-accent focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:size-11";
// The shared selected fill, so the accent keeps meaning "waiting on you".
const PICK = "flex min-h-11 grow cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-md border border-transparent px-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 data-[checked]:picked data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[checked]:data-[disabled]:opacity-100";

/** A project's factory state as a button that opens the sheet. */
export function FactoryButton({ project, factory, disabled, open, className }: { project: string; factory: FactoryBrief; disabled?: boolean; open: (project: string) => void; className?: string }) {
  const Icon = ICONS[factory.state];
  return <button type="button" disabled={disabled} onClick={() => open(project)} aria-label={`${factoryWord(factory.state)} in ${project}`}
    className={cn("flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-foreground disabled:opacity-50 max-md:min-h-11", className)}>
    <Icon aria-hidden className="size-3.5"/>{factoryWord(factory.state)}
  </button>;
}

/** The project screen's one-line status; pressing it opens the sheet. */
export function FactoryLine({ project, status, disabled, open }: { project: string; status: FactoryStatus; disabled?: boolean; open: (project: string) => void }) {
  const Icon = ICONS[status.state];
  return <button type="button" disabled={disabled} onClick={() => open(project)} aria-haspopup="dialog" data-factory-line={project}
    className="flex min-h-9 w-full min-w-0 items-center gap-2 border-b px-3 py-1 text-left text-xs text-muted-foreground hover:bg-accent focus-visible:-outline-offset-2 disabled:opacity-50 max-md:min-h-11">
    <Icon aria-hidden className={cn("size-3.5 shrink-0", status.runs.inFlight > 0 && "text-live")}/>
    <span className="min-w-0"><span className="font-medium text-foreground">Factory {stateLabel(status.state).toLowerCase()}</span>{statusParts(status).map(part => <span key={part}> · {part}</span>)}
      {status.held && status.state !== "draining" && <span> · new sessions held</span>}</span>
  </button>;
}

const refreshIn = (tick: NonNullable<FactoryStatus["tick"]>) => "at" in tick
  ? Math.min(Math.max(tick.at - Date.now() + TICK_GRACE_MS, MINUTE_MS / 2), REFRESH_MAX_MS) : MINUTE_MS;
/** The status with the limits just saved; null went back to the default. */
const withLimits = (status: FactoryStatus, { factoryRuns = status.runs.cap, lanes = status.lanes }: LimitChange): FactoryStatus =>
  ({ ...status, runs: { ...status.runs, cap: factoryRuns ?? DEFAULT_CAP }, lanes: lanes ?? DEFAULT_LANES });
const settingsOf = ({ plan, lanes, runs }: FactoryStatus) => JSON.stringify([plan, lanes, runs.cap]);

export const SAVED = "Saved";
export const RESTARTING = "Temmo is restarting…";

/**
 * GET /api/factory-status?project=<id>, or POST /api/factory with a change; both answer the status. A change sets fixed values,
 * so with `waiting` it is repeated while Temmo restarts (web/lib/ask-server.ts).
 */
export async function askFactory(project: string, change?: FactoryChange, request: typeof fetch = fetch, waiting?: () => void): Promise<Saved> {
  const result = change
    ? await askServer("/api/factory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, ...change }) }, { request, waiting })
    : await askServer("/api/factory-status?project=" + encodeURIComponent(project), { cache: "no-store" }, { request });
  return result.ok ? { ok: true, status: result.body.factory } : result;
}

/** Tells how a save ended: through `show` while its screen is open, else in a toast. */
export function useTell(project: string) {
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  return (text: string, failed: boolean, show: () => void) => {
    if (open.current) show();
    else if (failed) toast.error(`Factory in ${project}: ${text}`);
    else toast.success(`Factory in ${project}: saved`);
  };
}

/** The sheet's body: loads the project's status, and posts each change. */
export function FactoryControl({ project, ask = askFactory }: { project: string; ask?: typeof askFactory }) {
  const [status, setStatus] = useState<FactoryStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState<Told | null>(null);
  const tell = useTell(project);
  // The status the form was filled from; its edition restarts the form.
  const [filled, setFilled] = useState<{ from: FactoryStatus | null; edition: number }>({ from: null, edition: 0 });
  // Once a tick is due, read the status again: the runner may have stopped, or the factory changed elsewhere.
  useEffect(() => {
    if (!status?.tick || busy) return;
    let alive = true;
    const timer = setTimeout(async () => {
      const result = await ask(project);
      if (!alive) return;
      setStatus(result.ok ? result.status : { ...status, tick: { problem: result.error } });
    }, refreshIn(status.tick));
    return () => { alive = false; clearTimeout(timer); };
  }, [project, ask, status, busy]);
  useEffect(() => {
    let alive = true;
    void ask(project).then(result => {
      if (!alive) return;
      if (result.ok) { setStatus(result.status); setFilled({ from: result.status, edition: 0 }); } else setError(result.error);
    });
    return () => { alive = false; };
  }, [project, ask]);
  const save: Save = async (change, limits) => {
    const before = status;
    const from = change.plan ? "limits" : "state";
    const waiting = () => setTold({ from, text: RESTARTING });
    const end = (text: string, failed = false) => { setBusy(false); tell(text, failed, () => setTold({ from, text, failed })); };
    setBusy(true);
    setTold({ from, text: "Saving…" });
    // The state and the hold show at once; what follows from them waits for the server's answer.
    setStatus(last => last && { ...last, ...(change.state && !change.plan ? { state: change.state } : {}), ...(change.held === undefined ? {} : { held: change.held }) });
    const refused = limits ? await saveLimits(limits, fetch, waiting) : "";
    if (refused) { end("Not saved: " + refused, true); return false; }
    // Counted as the form's own even when the rest is refused, so the next read does not call them someone else's.
    if (limits) {
      setStatus(last => last && withLimits(last, limits));
      setFilled(last => ({ ...last, from: last.from && withLimits(last.from, limits) }));
    }
    const result = await ask(project, change, fetch, waiting);
    if (result.ok) {
      setStatus(result.status);
      if (change.plan) setFilled(last => ({ ...last, from: result.status }));
      end(SAVED);
    } else {
      setStatus(before && limits ? withLimits(before, limits) : before);
      end((limits ? "Run limit and lanes saved. The rest was not saved: " : "Not saved: ") + result.error, true);
    }
    return result.ok;
  };
  if (!status) return <p className={cn("px-4 pb-6 text-sm", error ? "text-destructive" : "text-muted-foreground")} role={error ? "alert" : undefined}>{error ? "Could not load the factory: " + error : "Loading factory…"}</p>;
  return <FactoryForm key={filled.edition} status={status} busy={busy} told={told} save={save}
    stale={filled.from !== null && settingsOf(status) !== settingsOf(filled.from)} reload={() => setFilled(last => ({ from: status, edition: last.edition + 1 }))}/>;
}

/** Reads the clock itself, outside the live region, so a passing minute is not announced. */
function NextTick({ tick }: { tick: NonNullable<FactoryStatus["tick"]> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS / 2);
    return () => clearInterval(timer);
  }, []);
  return <p className="-mt-3 text-sm text-muted-foreground tabular-nums">{nextTickText(tick, now)}</p>;
}

/** One stepper of the pair; 1 to 8 is the range lib/concurrency.ts accepts for both. */
function Limit({ label, fallback, value, set }: { label: string; fallback: number; value: number | null; set: (value: number | null) => void }) {
  return <Field className="flex min-w-0 flex-col gap-1">
    <FieldLabel className="text-sm">{label}</FieldLabel>
    <NumberInput value={value} onValueChange={next => set(next)} min={1} max={8} step={1}>
      <NumberInputGroup className="flex items-center gap-1">
        <NumberInputDecrement aria-label={"Decrease " + label.toLowerCase()} className={STEP}><Minus aria-hidden className="size-3.5"/></NumberInputDecrement>
        <NumberInputControl placeholder={String(fallback)} className={cn(INPUT, "w-full max-w-16 text-center tabular-nums")}/>
        <NumberInputIncrement aria-label={"Increase " + label.toLowerCase()} className={STEP}><Plus aria-hidden className="size-3.5"/></NumberInputIncrement>
      </NumberInputGroup>
    </NumberInput>
  </Field>;
}

const NEW_WINDOW = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" };
const ZONES = "factory-time-zones";

const Note = ({ told }: { told?: Told | null }): ReactNode => told && <p role={told.failed ? "alert" : undefined} className={cn("break-words", told.failed && "text-destructive")}>{told.text}</p>;

/** stale: the settings changed since the form was filled. An untouched form reloads; one with edits waits for the operator. */
export function FactoryForm({ status, busy, told, save, stale = false, reload }: { status: FactoryStatus; busy: boolean; told?: Told | null; save: Save; stale?: boolean; reload?: () => void }) {
  const { plan } = status;
  // Scheduled needs a window before it can be saved, so picking it without one opens the form first.
  const [choosing, setChoosing] = useState(false);
  const [window, setWindow] = useState(plan?.window ?? NEW_WINDOW);
  const [ceiling, setCeiling] = useState<number | null>(plan?.runsPerDay ?? null);
  const [cap, setCap] = useState<number | null>(status.runs.cap);
  const [lanes, setLanes] = useState<number | null>(status.lanes);
  const [timeZone, setTimeZone] = useState(plan?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? status.timeZone);
  const values = JSON.stringify([window, ceiling, cap, lanes, timeZone]);
  const [saved, setSaved] = useState(values);
  const [typed, setTyped] = useState(false);
  const edited = choosing || typed || values !== saved;
  useEffect(() => { if (stale && !edited) reload?.(); }, [stale, edited, reload]);
  const shown = choosing ? "scheduled" : status.state;
  const pick = async (state: string | null) => {
    if (!state) return;
    if (state === "scheduled" && !plan?.window) { setChoosing(true); return; }
    if (await save({ state: state as FactoryName })) setChoosing(false);
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stale) return;
    const next = { timeZone, runsPerDay: ceiling, window: shown === "scheduled" ? window : plan?.window ?? null };
    const limits: LimitChange = { ...(cap !== status.runs.cap ? { factoryRuns: cap } : {}), ...(lanes !== status.lanes ? { lanes } : {}) };
    if (await save({ plan: next, ...(choosing ? { state: "scheduled" as const } : {}) }, Object.keys(limits).length ? limits : undefined)) { setChoosing(false); setTyped(false); setSaved(values); }
  };
  // Off, or outside its window: a pause here must not start the merge sweep, so it only holds sessions.
  const idle = !status.starts && status.state !== "draining";
  const overnight = window.end <= window.start;
  return <div className="flex flex-col gap-4 px-4 pb-6">
    <RadioGroup value={shown} onValueChange={next => void pick(next)} disabled={busy} aria-label="Factory state" className="flex flex-wrap gap-0.5 rounded-lg border bg-muted p-1">
      {FACTORY_STATES.map(([id, label]) => {
        const Icon = ICONS[id as FactoryName];
        return <Radio key={id} value={id} disabled={id === "draining" && idle} className={PICK}><Icon aria-hidden className="size-3.5"/>{label}</Radio>;
      })}
    </RadioGroup>
    <div className="flex flex-col gap-1 text-sm" aria-live="polite">
      <p>{FACTORY_STATES.find(([id]) => id === shown)?.[2]}</p>
      <p className="text-muted-foreground tabular-nums">{choosing ? "Not saved yet: set the window below." : statusParts(status).join(" · ")}</p>
      {idle && <p className="text-muted-foreground">Draining is unavailable: the factory is not running, so nothing drains.</p>}
      {status.problem && <p className="break-words text-destructive">{status.problem}</p>}
      {told?.from === "state" && <Note told={told}/>}
    </div>
    {status.tick && <NextTick tick={status.tick}/>}
    {idle && <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
      <p className="min-w-0 flex-1 basis-48">{status.held ? "New sessions and threads are held." : "New sessions and threads can start."}</p>
      <button type="button" disabled={busy} onClick={() => void save({ held: !status.held })} className={cn(BUTTON, "border")}>{status.held ? "Allow new sessions" : "Hold new sessions"}</button>
    </div>}
    <form onSubmit={submit} onInput={() => setTyped(true)} aria-label="Factory limits" className="flex flex-col gap-4 border-t pt-4">
      {shown === "scheduled" && <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="pb-2 text-sm font-medium">Window</legend>
        <CheckboxGroup value={window.days.map(String)} onValueChange={days => setWindow({ ...window, days: days.map(Number).sort((a, b) => a - b) })} aria-label="Days the window opens" className="grid grid-cols-7 gap-1">
          {DAYS.map((label, day) => <Checkbox key={label} value={String(day)} aria-label={DAY_NAMES[day]} className={cn(PICK, "border-border px-0")}>{label}</Checkbox>)}
        </CheckboxGroup>
        <div className="grid grid-cols-2 gap-2">
          <Field className="flex min-w-0 flex-col gap-1"><FieldLabel className="text-sm">Opens</FieldLabel>
            <Input type="time" required value={window.start} onValueChange={start => setWindow({ ...window, start })} className={INPUT}/></Field>
          <Field className="flex min-w-0 flex-col gap-1"><FieldLabel className="text-sm">Closes{overnight ? " next day" : ""}</FieldLabel>
            <Input type="time" required value={window.end} onValueChange={end => setWindow({ ...window, end })} className={INPUT}/></Field>
        </div>
      </fieldset>}
      <div className="flex flex-col gap-1">
        <div className="grid grid-cols-2 gap-3">
          <Limit label="Run limit" fallback={DEFAULT_CAP} value={cap} set={setCap}/>
          <Limit label="Lanes per run" fallback={DEFAULT_LANES} value={lanes} set={setLanes}/>
        </div>
        <p className="text-xs text-muted-foreground">Both apply to every project. Empty uses the default. A factory run already started keeps its lanes.</p>
      </div>
      <Field className="flex min-w-0 flex-col gap-1">
        <FieldLabel className="text-sm">Factory runs per day</FieldLabel>
        <NumberInput value={ceiling} onValueChange={next => setCeiling(next)} min={1} max={500} step={1}>
          <NumberInputGroup className="flex items-center gap-1">
            <NumberInputDecrement aria-label="Decrease factory runs per day" className={STEP}><Minus aria-hidden className="size-3.5"/></NumberInputDecrement>
            <NumberInputControl placeholder="No ceiling" className={cn(INPUT, "w-28 text-center tabular-nums")}/>
            <NumberInputIncrement aria-label="Increase factory runs per day" className={STEP}><Plus aria-hidden className="size-3.5"/></NumberInputIncrement>
          </NumberInputGroup>
        </NumberInput>
        <FieldDescription className="text-xs text-muted-foreground">Empty means no ceiling. Failed runs count.</FieldDescription>
      </Field>
      <Field className="flex min-w-0 flex-col gap-1">
        <FieldLabel className="text-sm">Timezone</FieldLabel>
        <Input value={timeZone} onValueChange={setTimeZone} required list={ZONES} autoCapitalize="off" autoCorrect="off" spellCheck={false} className={INPUT}/>
        <datalist id={ZONES}>{Intl.supportedValuesOf("timeZone").map(zone => <option key={zone} value={zone}/>)}</datalist>
        <FieldDescription className="text-xs text-muted-foreground">The window and the daily count follow this clock, daylight saving included.</FieldDescription>
      </Field>
      {stale && edited && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
        <p className="min-w-0 flex-1 basis-48">Settings changed elsewhere. Reload to save; your edits here are lost.</p>
        <button type="button" onClick={reload} className={cn(BUTTON, "border")}>Reload</button>
      </div>}
      <div className="flex items-center justify-end gap-3">
        {/* "Saved" leaves once a field changes, so it never stands beside an unsaved edit. */}
        <div role="status" className="min-w-0 flex-1 text-sm">{told?.from === "limits" && !busy && (told.failed || !edited) && <Note told={told}/>}</div>
        <Button type="submit" disabled={busy || stale || (shown === "scheduled" && !window.days.length)} pendingAnnouncement="Saving" className={cn(BUTTON, SOLID, "shrink-0")}>{busy ? told?.text ?? "Saving…" : choosing ? "Save and schedule" : "Save limits"}</Button>
      </div>
    </form>
  </div>;
}
