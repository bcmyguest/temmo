"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, ListPlus, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { HarnessLogo, hasLogo } from "./logos";
import { cn } from "@/lib/utils";
import { activeModel, codeModeField, flatModels, modeChoice, modeOptions, modelGroups, modelLabel, moveActive, harnessPlaces, permissionChoice, DEFAULT_MODEL_LABEL } from "@/lib/new-session";
import { HARNESS_MODE_NAMES, RUNNER_MODE_SUMMARIES } from "@/lib/permission-modes";
import { modelStore, recentModels, rememberModel } from "@/lib/model-memory";
import { EMPTY_PICK, envChoice, envOptions, envPayload } from "@/lib/branch-picker";
import { useCoarsePointer } from "./coarse-pointer";
import { NoSandboxNotice } from "./no-sandbox";
import { useSameWork } from "./same-work";
import { LoginNotice, useMissingLogin } from "./login-notice";
import { SessionToolbar, SwitchedNotice } from "./session-toolbar";
import { CompareAgents, CompareLogins, useCompareStart } from "./compare-start";
import { ThreadPicker } from "./thread-picker";
import { initialChoice } from "@/lib/start-default";
import { conversationKey, drafts } from "@/lib/view-memory";
import { selectionHash } from "@/lib/selection";

export const PROMPT_PLACEHOLDER = "Plan, search, build anything";
const MODE_HINTS = { agent: "Build and edit", ask: "Answers, read-only", plan: "Plans, read-only" };

/** The round button at a pill row's start; the popover it opens carries the choices. */
function Pill({ open, label, className, children, ...props }) {
  return <PopoverTrigger asChild>
    <button type="button" aria-label={label} title={label} {...props}
      className={cn("flex h-7 min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground disabled:pointer-events-none disabled:opacity-50",
        open && "bg-muted text-foreground", className)}>
      {children}
      <ChevronDown className="size-3 shrink-0 opacity-60"/>
    </button>
  </PopoverTrigger>;
}

/** A harness logo in a small disc, so a model row reads as its harness at a glance. */
function Mark({ harness }) {
  return <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-md bg-muted">
    {hasLogo(harness) ? <HarnessLogo peer={harness} className="size-2.5 text-foreground/70"/>
      : <span className="font-mono text-xs leading-none text-foreground/70">{String(harness || "").slice(0, 1).toUpperCase()}</span>}
  </span>;
}

/** A menu heading above a run of rows. */
function MenuLabel({ children }) {
  return <p className="px-2 pb-0.5 pt-1.5 text-xs font-medium text-muted-foreground">{children}</p>;
}

function ModePill({ mode, harness, set }) {
  const [open, setOpen] = useState(false);
  const options = modeOptions(harness);
  const current = options.find(option => option.id === mode) || options[0];
  if (!current) return null;
  return <Popover open={open} onOpenChange={setOpen}>
    <Pill open={open} label={"Mode: " + current.label}>
      <span className="truncate font-medium text-foreground">{current.label}</span>
    </Pill>
    <PopoverContent className="w-56">
      <MenuLabel>Mode</MenuLabel>
      <div role="listbox" aria-label="Mode">
        {options.map(option => <button type="button" role="option" aria-selected={option.id === current.id} key={option.id}
          onClick={() => { set(option.id); setOpen(false); }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{option.label}</span>
            <span className="truncate text-xs text-muted-foreground">{MODE_HINTS[option.id] || option.id}</span>
          </span>
          {option.id === current.id && <Check className="size-3.5 shrink-0 text-foreground"/>}
        </button>)}
      </div>
    </PopoverContent>
  </Popover>;
}

/** The permission mode this start runs in: the configured default, changeable for this one thread. */
function PermissionPill({ choice, harness, set }) {
  const [open, setOpen] = useState(false);
  if (!choice) return null;
  const names = HARNESS_MODE_NAMES[harness] || {};
  const label = "Permission: " + (names[choice.current] || choice.label) + (choice.fixed ? " (OpenShell)" : "");
  if (choice.fixed) return <span title={label} aria-label={label} data-permission-pick={choice.current}
    className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground"><ShieldCheck aria-hidden className="size-3.5 shrink-0"/><span className="truncate">{names[choice.current] || choice.label}</span></span>;
  return <Popover open={open} onOpenChange={setOpen}>
    <Pill open={open} label={label} data-permission-pick={choice.current}>
      <ShieldCheck aria-hidden className="size-3.5 shrink-0"/>
      <span className="truncate font-medium text-foreground">{names[choice.current] || choice.label}</span>
    </Pill>
    <PopoverContent className="w-72">
      <MenuLabel>Permission · this thread</MenuLabel>
      <div role="listbox" aria-label="Permission mode">
        {choice.modes.map(mode => <button type="button" role="option" aria-selected={mode === choice.current} key={mode}
          onClick={() => { set(mode); setOpen(false); }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{names[mode] || mode}</span>
            <span className="text-xs text-muted-foreground">{RUNNER_MODE_SUMMARIES[mode] || mode}</span>
          </span>
          {mode === choice.current && <Check className="size-3.5 shrink-0 text-foreground"/>}
        </button>)}
      </div>
    </PopoverContent>
  </Popover>;
}

/**
 * The project this start goes to. Every project has its own models, places and threads, so picking one here asks the
 * console to reopen the composer there; the draft typed so far travels with it. Starting a chat in another project no
 * longer needs a trip to the sidebar.
 */
function ProjectPill({ projects, project, busy, switchTo }) {
  const [open, setOpen] = useState(false);
  if (projects.length < 2) return <span className="min-w-0 truncate font-medium text-foreground">{project}</span>;
  return <Popover open={open} onOpenChange={setOpen}>
    <Pill open={open} label={"Project: " + project} className="min-w-0 shrink">
      <span className="min-w-0 max-w-40 truncate font-medium text-foreground sm:max-w-72">{project}</span>
    </Pill>
    <PopoverContent className="max-h-80 w-72 overflow-y-auto">
      <MenuLabel>Project</MenuLabel>
      <div role="listbox" aria-label="Project">
        {projects.map(item => <button type="button" role="option" aria-selected={item.id === project} key={item.id} disabled={busy}
          aria-label={[item.id, item.paused && "paused", (item.waiting || 0) > 0 && item.waiting + " waiting on you"].filter(Boolean).join(", ")}
          onClick={() => { setOpen(false); if (item.id !== project) switchTo(item.id); }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50">
          <span className="min-w-0 flex-1 break-all">{item.id}</span>
          {item.paused && <span className="shrink-0 text-xs text-muted-foreground">paused</span>}
          {(item.waiting || 0) > 0 && <span className="shrink-0 text-xs font-medium text-primary">{item.waiting} waiting on you</span>}
          {item.id === project && <Check className="size-3.5 shrink-0 text-foreground"/>}
        </button>)}
      </div>
    </PopoverContent>
  </Popover>;
}

const reveal = row => row?.scrollIntoView({ block: "nearest" });

function ModelPill({ choice, startable, models, first, set }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Rows scroll into view for the keyboard only, and a list that scrolls under a resting pointer keeps its position.
  const follow = useRef(true);
  const groups = useMemo(() => modelGroups({ startable, models, query, first }), [startable, models, query, first]);
  const listed = useMemo(() => flatModels(groups), [groups]);
  // Where each harness's run starts in the flat list, so a row knows its keyboard index without a search.
  const offsets = useMemo(() => groups.map((_, i) => groups.slice(0, i).reduce((at, group) => at + group.models.length, 0)), [groups]);
  const moveTo = index => { follow.current = true; setActive(index); };
  // A fresh open starts on the current model in the whole list; a search starts on its best match.
  const show = next => {
    setOpen(next);
    setQuery("");
    moveTo(Math.max(listed.findIndex(item => item.harness === choice.harness && item.model === choice.model), 0));
  };
  const pick = item => { set(item); show(false); };
  const loading = Object.keys(models || {}).length === 0;
  // The keyboard position is clamped to the list, so a shorter result set never hides the highlight.
  const cursor = Math.min(active, Math.max(listed.length - 1, 0));
  return <Popover open={open} onOpenChange={show}>
    <Pill open={open} label={"Model: " + modelLabel(choice)} className="min-w-32 flex-1 shrink sm:min-w-0 sm:flex-none">
      <Mark harness={choice.harness}/>
      <span className="min-w-0 max-w-40 truncate font-medium text-foreground sm:max-w-56">{modelLabel(choice)}</span>
    </Pill>
    <PopoverContent className="w-[min(22rem,calc(100vw-1.5rem))] p-0">
      <div className="border-b p-2">
        <input autoFocus value={query} onChange={event => { setQuery(event.target.value); moveTo(0); }}
          onKeyDown={event => {
            if (event.key === "ArrowDown") { moveTo(moveActive(cursor, 1, listed.length)); event.preventDefault(); }
            else if (event.key === "ArrowUp") { moveTo(moveActive(cursor, -1, listed.length)); event.preventDefault(); }
            else if (event.key === "Enter") {
              const item = activeModel(listed, cursor);
              if (item) { pick(item); event.preventDefault(); }
            }
          }}
          aria-label="Search models" placeholder="Search models" role="combobox" aria-expanded="true" aria-controls="model-list" aria-activedescendant={listed.length ? "model-option-" + cursor : undefined}
          className="h-8 w-full rounded-lg bg-transparent px-2 text-sm outline-none placeholder:text-muted-foreground"/>
      </div>
      <div id="model-list" role="listbox" aria-label="Models" className="max-h-72 overflow-y-auto p-1">
        {listed.length === 0 ? <p className="px-2 py-6 text-center text-xs text-muted-foreground">
          {loading ? "Models are still loading." : "No model matches."}</p>
          : groups.map((group, groupIndex) => <div key={group.harness} role="group" aria-label={group.label}>
            <MenuLabel>{group.label}</MenuLabel>
            {group.models.map((model, indexInGroup) => {
              const selected = group.harness === choice.harness && model === choice.model;
              const index = offsets[groupIndex] + indexInGroup;
              return <button type="button" role="option" aria-selected={selected} key={group.harness + ":" + model}
                id={"model-option-" + index} ref={index === cursor && follow.current ? reveal : undefined}
                onMouseMove={() => { follow.current = false; setActive(index); }} onClick={() => pick({ harness: group.harness, model })}
                className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm max-sm:min-h-11",
                  index === cursor && "bg-accent text-accent-foreground")}>
                <span className={cn("min-w-0 flex-1 truncate font-mono text-xs", selected && "font-semibold")}>{model || DEFAULT_MODEL_LABEL}</span>
                {selected && <Check className="size-3.5 shrink-0 text-foreground"/>}
              </button>;
            })}
          </div>)}
      </div>
    </PopoverContent>
  </Popover>;
}

/** Native code mode on or off for this start; shown only for a harness whose start can use it. */
function CodeModePill({ harness, mode, place, on, set }) {
  if (codeModeField(harness, on, mode, place).codeMode === undefined) return null;
  const label = "Code mode: " + (on ? "on" : "off");
  return <button type="button" aria-label={label} title={label} aria-pressed={on} onClick={() => set(!on)}
    className={cn("flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 font-mono text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
      on && "text-foreground")}>
    {"{}"}<span className="truncate">{on ? "Code" : "Code off"}</span>
  </button>;
}

/**
 * The new-agent dialogue, shaped like Cursor's composer: the prompt first, then one pill row (mode, model, place) with
 * a round send button at its end. The harness comes from the chosen model, never from text typed into the prompt.
 */
export function NewAgentComposer({ project, projects = [], agents = [], startable = [], places: offered = ["folder"], startPlace = "folder", sandboxHarnesses = [], noSandbox = {}, sandboxDown = null, hostStarts = false, models = {}, startDefault, codeModeDefault = true, permissionDefaults, disabled, start, close, open, threads = [], tasks = [], now = 0, thread = "", setThread = () => {}, switchProject, draft = "" }) {
  // The project's recent picks, newest first; the console remounts the composer on a project switch.
  const [recent, setRecent] = useState(() => recentModels(modelStore(), project));
  const first = useMemo(() => [...recent, ...(startDefault ? [startDefault] : [])], [recent, startDefault]);
  const [choice, setChoice] = useState(() => initialChoice({ startable, models, setting: startDefault, recent }));
  const [codeMode, setCodeMode] = useState(codeModeDefault !== false);
  const [mode, setMode] = useState(() => modeChoice("agent", choice.harness));
  const places = harnessPlaces(offered, choice.harness, sandboxHarnesses);
  const [chosenEnv, setEnv] = useState(() => envChoice("", envOptions(places), startPlace));
  // An env picked on the toolbar outranks the configured place while the harness can still use it.
  const envPicked = useRef(false);
  // Why this harness has no sandbox here; the start waits for the person's yes unless Settings remembers it.
  const [accepted, setAccepted] = useState("");
  // A start in a thread runs in that thread's worktree, so place and code mode drop out (web/server/ui.ts start).
  const inThread = Boolean(thread) && threads.some(item => item.id === thread);
  const compare = useCompareStart({ project, lead: choice, startable, noSandbox, allowed: !inThread && offered.includes("worktree") });
  const unsandboxed = compare.reason || noSandbox[choice.harness] || "";
  // A stopped sandbox: the start takes a host place, and the OpenShell choice returns once the sandbox answers.
  const stopped = sandboxDown && unsandboxed === sandboxDown.reason ? sandboxDown : null;
  const usable = stopped ? places.filter(id => id !== "openshell") : places;
  // A place picked meanwhile holds only while the sandbox is stopped.
  const [hostPick, setHostPick] = useState("");
  // A yes answers one outage: it goes when the sandbox comes back.
  useEffect(() => { if (!unsandboxed) { setAccepted(""); setHostPick(""); } }, [unsandboxed]);
  const blocked = Boolean(unsandboxed) && !hostStarts && accepted !== unsandboxed;
  // Attempts run in a sandbox each; only the yes that lets a session run without one moves them to worktrees, all at once.
  const env = compare.on ? ((unsandboxed && !blocked) || (hostStarts && !offered.includes("openshell")) ? "worktree" : "openshell") : envChoice((stopped && hostPick) || chosenEnv, envOptions(usable));
  // A pick belongs to the place it was made for, so another place starts without one.
  const [held, setHeld] = useState({ env: "", pick: EMPTY_PICK });
  const pick = held.env === env || compare.on ? held.pick : EMPTY_PICK;
  const setPick = next => setHeld({ env, pick: next });
  // Whether a picked base moved this start off the local folder; the notice says so and offers it back.
  const [moved, setMoved] = useState(false);
  const setPlace = next => { setMoved(false); setHeld({ env: next, pick: EMPTY_PICK }); if (stopped) return setHostPick(next); envPicked.current = true; setEnv(next); };
  // The shared folder never changes branch, so another base there means a new worktree; OpenShell keeps its place and takes the base.
  const startFrom = next => { setPlace("worktree"); setHeld({ env: "worktree", pick: next }); setMoved(true); };
  const [current, setCurrent] = useState("");
  const place = env === "existing" ? "worktree" : env;
  const [result, setResult] = useState(null);
  const [posting, setPosting] = useState(false);
  // The draft survives a project switch (the console remounts the composer with it), a close and a reload.
  const draftKey = conversationKey(project, "#new");
  const [text, setText] = useState(() => draft || drafts.get(draftKey, ""));
  const setDraft = value => { setText(value); drafts.set(draftKey, value); };
  const moveTo = id => { drafts.set(draftKey, ""); drafts.set(conversationKey(id, "#new"), text); switchProject?.(id, text); };
  // "Start and add another" leaves the composer open; this row links to the thread it just started.
  const [added, setAdded] = useState(null);
  const addedReady = Boolean(added?.session) && agents.some(agent => agent.id === added.session);
  // A picked model or harness outranks the configured default when the model lists arrive later.
  const picked = useRef(false);
  const busy = disabled || posting;
  const login = useMissingLogin(project, choice.harness, choice.model || "", result);
  const coarse = useCoarsePointer();
  // The session's chat opens once its status arrives, as the old panel did; a failed start keeps the panel.
  const joined = result?.session && agents.some(agent => agent.id === result.session) ? result.session : "";

  useEffect(() => {
    if (!joined) return;
    close();
    open(joined);
  }, [joined]);
  useEffect(() => {
    // A pick outranks the default, but only while the project can still start it (a peer removed, a CLI gone).
    if (picked.current && startable.includes(choice.harness)) return;
    picked.current = false;
    const next = initialChoice({ startable, models, setting: startDefault, recent });
    setChoice(current => (current.harness === next.harness && current.model === next.model ? current : next));
  }, [startable, models, startDefault, recent, choice.harness]);
  // A harness change keeps the mode when it still supports it, else takes its first.
  useEffect(() => { setMode(current => modeChoice(current, choice.harness)); }, [choice.harness]);
  // A permission pick belongs to one harness's modes, so a harness change returns to the configured default.
  const [permissionPick, setPermissionPick] = useState("");
  useEffect(() => { setPermissionPick(""); }, [choice.harness]);
  // A place can vanish when the project's snapshot changes (a sandbox stopped, a worktree no longer possible).
  useEffect(() => { setEnv(current => envChoice(envPicked.current ? current : "", envOptions(places), startPlace)); }, [places.join(","), startPlace]);

  const canSend = !busy && !blocked && Boolean(text.trim()) && Boolean(choice.harness) && (inThread || env !== "existing" || Boolean(pick.worktreePath));
  const codeOn = !inThread && codeModeField(choice.harness, codeMode, mode, place).codeMode === true;
  const permission = permissionChoice(permissionDefaults, choice.harness, { mode, place: inThread && place !== "openshell" ? "folder" : place, codeMode: codeOn, pick: permissionPick });
  const failure = result && result.status !== "started" ? [result.status, result.detail].filter(Boolean).join(" · ") : "";

  // The notice waits for the next prompt after a start, so it does not read as a fault of the one that went through.
  const justStarted = !text.trim() && Boolean(added || result?.status === "started");
  // For a button that goes away with the focus on it; a phone keeps its keyboard closed.
  function refocus() {
    if (!coarse) document.getElementById("new-agent-prompt")?.focus();
  }
  const same = useSameWork({ text, threads, tasks, worktree: env === "existing" ? pick.worktreePath : "", inThread, setThread, submit, refocus });
  function accept() {
    setAccepted(unsandboxed);
    refocus();
  }

  function choose(item) {
    picked.current = true;
    setChoice(item);
    rememberModel(modelStore(), project, item);
    setRecent(recentModels(modelStore(), project));
  }
  async function submit({ another = false } = {}) {
    const prompt = text.trim();
    if (!canSend || !prompt || same.hold({ another })) return;
    setPosting(true);
    setResult(null);
    setAdded(null);
    try {
      if (compare.on) {
        const next = await compare.start(prompt, pick.base || current || "HEAD", unsandboxed !== "" && accepted === unsandboxed);
        if (next?.status === "started") { setDraft(""); close(); location.hash = selectionHash({ project, level: "thread", thread: next.thread }); } else setResult(next);
        return;
      }
      // A new worktree always names its base, so the toolbar's "from main" is what git uses.
      const where = envPayload(env, env === "worktree" ? { ...pick, base: pick.base || current || "HEAD" } : pick);
      const payload = { harness: choice.harness, prompt, startMode: mode, ...(inThread ? { thread } : where), ...(unsandboxed && accepted === unsandboxed ? { noSandbox: true } : {}), ...(choice.model ? { model: choice.model } : {}), ...(inThread ? {} : codeModeField(choice.harness, codeMode, mode, place)), ...(permission?.send || {}) };
      const next = await start(payload);
      const started = next?.status === "started";
      if (another && started) setAdded({ session: next.session, prompt, warning: next.warning }); else setResult(next);
      if (started) setDraft("");
      // One yes covers one start, also one the runner still has to make.
      if (started || next?.status === "queued") setAccepted("");
    } catch (error) {
      setResult({ status: "failed", detail: error.message });
    } finally {
      setPosting(false);
    }
  }
  // Enter sends from a keyboard; Shift+Enter keeps the newline; Escape closes. A phone's return key types a newline,
  // because there the send button is the way to submit.
  function onKeyDown(event) {
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); submit({ another: true }); return; }
    if (coarse || event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submit();
  }

  return <section aria-label="New session" className="mx-auto mt-2 w-full max-w-3xl">
    <div className="rounded-2xl bg-card p-2 shadow-surface focus-within:ring-2 focus-within:ring-ring">
      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <h2 className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span className="shrink-0">Start in</span>
          <ProjectPill projects={projects} project={project} busy={busy} switchTo={moveTo}/>
          <span className="shrink-0">→</span>
          <ThreadPicker project={project} threads={threads} agents={agents} tasks={tasks} now={now} thread={inThread ? thread : ""} set={setThread}/>
        </h2>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Close new session" disabled={posting} onClick={close}><X/></Button>
      </div>
      {startable.length === 0 ? <p className="px-2 pb-2 pt-1 text-sm text-muted-foreground">No harness is installed and configured for this project.</p>
        : <>
          <Textarea id="new-agent-prompt" aria-label="Prompt" value={text} onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown}
            placeholder={PROMPT_PLACEHOLDER} disabled={busy} rows={3} autoFocus
            className="min-h-24 resize-none border-0 bg-transparent px-2 py-1 text-base shadow-none field-sizing-content focus-visible:ring-0 md:text-base dark:bg-transparent"/>
          <div className="flex items-center gap-1 px-0.5 pt-1 max-sm:flex-wrap">
            {!compare.on && <ModePill mode={mode} harness={choice.harness} set={setMode}/>}
            <ModelPill choice={choice} startable={startable} models={models} first={first} set={choose}/>
            {!inThread && !compare.on && <CodeModePill place={place} mode={mode} harness={choice.harness} on={codeMode} set={setCodeMode}/>}
            {!compare.on && <PermissionPill choice={permission} harness={choice.harness} set={setPermissionPick}/>}
            {!compare.on && <Button type="button" variant="ghost" size="icon" aria-label="Start and add another" title="Start and add another (Ctrl or ⌘ + Enter)" disabled={!canSend}
              onClick={() => submit({ another: true })} className="ml-auto size-8 shrink-0 rounded-md"><ListPlus/></Button>}
            <Button type="button" size="icon" aria-label={compare.on ? `Start ${compare.count} agents` : "Start session"} disabled={!canSend} onClick={() => submit()}
              className={cn("size-8 shrink-0 rounded-md", compare.on && "ml-auto")}><ArrowUp/></Button>
          </div>
          {!inThread && offered.includes("worktree") && <CompareAgents compare={compare} disabled={busy} onHost={env === "worktree"}
            picker={(item, set) => <ModelPill choice={item} startable={startable} models={models} first={first} set={set}/>}/>}
        </>}
    </div>
    {startable.length > 0 && same.line}
    {startable.length > 0 && login && <LoginNotice login={login} next="then start the session."/>}
    <CompareLogins project={project} compare={compare} lead={choice.harness} again={result}/>
    {startable.length > 0 && blocked && !justStarted && <NoSandboxNotice title={compare.on ? "No sandbox for these agents" : undefined} reason={unsandboxed} fix={stopped} disabled={busy} accept={accept}/>}
    {startable.length > 0 && !inThread && !blocked && <SessionToolbar project={project} places={compare.on ? [env] : usable} bases={compare.on} env={env} setEnv={setPlace}
      pick={pick} setPick={setPick} startFrom={startFrom} setCurrent={setCurrent} disabled={busy}/>}
    {!inThread && !blocked && !compare.on && env === "worktree" && moved && <SwitchedNotice base={pick.base} current={current} undo={() => setPlace("folder")}/>}
    {startable.length > 0 && unsandboxed && !blocked && <p role="status" data-new-session-status="host-only" className="px-2 pt-1.5 text-xs text-muted-foreground">
      Runs on this machine, no sandbox: {unsandboxed}.{stopped && <> {stopped.lead}: <code className="font-mono break-words">{stopped.command}</code></>}</p>}
    {added && <p role="status" data-new-session-status="added" className="flex min-w-0 items-center gap-1 px-2 pt-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">Started “{added.prompt}”{added.warning ? " · " + added.warning : ""}</span>
      {addedReady && <Button type="button" variant="link" size="xs" className="min-h-11 shrink-0 md:min-h-0" onClick={() => { close(); open(added.session); }}>Open</Button>}</p>}
    {posting && compare.on && <p role="status" data-new-session-status="starting" className="px-2 pt-1.5 text-xs text-muted-foreground">Starting {compare.count} agents…</p>}
    {failure && <p role="status" data-new-session-status="failed" className="px-2 pt-1.5 text-xs text-destructive">{failure}</p>}
    {result?.status === "started" && <p role="status" data-new-session-status="started" className="px-2 pt-1.5 text-xs text-muted-foreground">
      {[result.detail, result.permissionMode && "permission " + result.permissionMode, result.warning].filter(Boolean).join(" · ")}{result.session && !joined ? " · waiting for " + result.session.split("#")[1] + " to report" : ""}</p>}
  </section>;
}
