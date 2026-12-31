"use client";
// The Settings page: every operator setting on one scrolling page with a search, at its own address; level=settings&section=<id> opens it at that group.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Input } from "@ui-sdk/react/input";
import { ChevronRight, X } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { ChoiceList } from "@/components/ui/choice-list";
import { cn } from "@/lib/utils";
import { ALERT_LEVELS, readRememberedAlertLevel, rememberAlertLevel, shownAlertLevel } from "@/lib/alert-level";
import { appChannel } from "@/lib/app-push";
import { keepScroll } from "@/lib/keep-scroll";
import { THEME_LABELS, searchItems, searchSections, visibleSections } from "@/lib/settings-sections";
import { AutoMergeSetting } from "./auto-merge";
import { ConcurrencyLimits } from "./concurrency";
import { HarnessLessons, lessonText, type Library } from "./lessons";
import { HostStartsSetting } from "./no-sandbox";
import { PushSettings, type usePushState } from "./push-state";
import { PreviewsSettings } from "./previews";
import { ScheduledJobs } from "./scheduled";
import { ask } from "./setting-switch";
import { FallbacksSettings, LimitActionSetting } from "./settings";
import { useGroupScroll, useHeldHeight } from "./settings-scroll";

type Section = [id: string, label: string, settings: Record<string, string>];
export type SettingsProps = {
  section: string; wide: boolean; closed: string[]; account?: string;
  // The bell's own state and actions, so the page and the bell never disagree.
  alerts: { level?: string; levelDisabled: boolean; setLevel: (level: string) => void; push: ReturnType<typeof usePushState> };
  // The project whose lessons show first, and every one to pick from.
  project: string; projects: string[];
  navigate: (next: Record<string, unknown>) => void; reopen: (name: string) => void; signOut?: () => void;
  openTask: (project: string, task: string) => void;
};

const LINK = "flex min-h-11 w-full items-center rounded-md px-3 text-left text-sm hover:bg-sidebar-accent aria-[current=location]:bg-sidebar-accent aria-[current=location]:font-semibold";
const TITLE = "text-[0.9375rem] leading-snug font-semibold";
const PAD = "px-4 py-4";
// These start as one line with their count, because their rows can fill several screens.
const FOLDED = ["lessons", "closed"];
// Heights in px before a setting has loaded once in this tab, measured with a few rows in each.
const GUESSED = new Map([["device", 124], ["fallbacks", 290], ["concurrency", 640], ["jobs", 160]]);

/** The server's alert level, or before the first state frame this browser's last choice, as the bell shows it. */
const alertLevel = (level?: string) => shownAlertLevel(level, readRememberedAlertLevel(globalThis.localStorage));

/** One setting's controls, by its group and key in lib/settings-sections.js. */
function Control({ name, props }: { name: string; props: SettingsProps }) {
  const { theme, setTheme } = useTheme();
  switch (name) {
    case "level": return <section aria-label="Phone alerts" className={cn(PAD, "flex flex-col gap-3")}>
      <ChoiceList question="Phone alerts" options={ALERT_LEVELS.map(([, label]) => ({ label }))} value={[ALERT_LEVELS.find(([level]) => level === alertLevel(props.alerts.level))?.[1] || ""]}
        disabled={props.alerts.levelDisabled} onValueChange={next => {
          const level = ALERT_LEVELS.find(([, label]) => label === next[0])?.[0];
          if (!level) return;
          rememberAlertLevel(globalThis.localStorage, level);
          props.alerts.setLevel(level);
        }}/>
      <p className="text-xs text-muted-foreground">Which notifications buzz the phone; every message still reaches the chat.</p>
    </section>;
    case "device": return <section aria-label="This device" className={cn(PAD, "flex flex-col gap-3")}><h3 className={TITLE}>This device</h3><PushSettings push={props.alerts.push}/></section>;
    case "theme": return <div className={PAD}><ChoiceList question="Theme" options={THEME_LABELS.map(([, label]) => ({ label }))} value={[THEME_LABELS.find(([id]) => id === theme)?.[1] || "System"]}
      onValueChange={next => { const id = THEME_LABELS.find(([, label]) => label === next[0])?.[0]; if (id) setTheme(id); }}/></div>;
    case "fallbacks": return <section aria-label="Fallback models" className="flex flex-col gap-2 pt-4"><h3 className={cn(TITLE, "px-4")}>Fallback models</h3><FallbacksSettings/></section>;
    case "limit": return <LimitActionSetting className={PAD}/>;
    case "concurrency": return <section aria-label="Concurrency limits" className="flex flex-col gap-2 pt-4"><h3 className={cn(TITLE, "px-4")}>Concurrency limits</h3><ConcurrencyLimits/></section>;
    case "host": return <HostStartsSetting className={PAD}/>;
    case "merge": return <AutoMergeSetting className={PAD}/>;
    case "previews": return <PreviewsSettings/>;
    case "jobs": return <ScheduledJobs project="" openRun={(hash: string) => { location.hash = hash.slice(1); }}/>;
    case "user": return <div className={cn(PAD, "flex flex-col items-start gap-3")}>
      {props.account && <p className="text-sm">Signed in as {props.account}</p>}
      <Button variant="outline" onClick={props.signOut} className="min-h-11">Sign out</Button>
    </div>;
    default: return <ServerSetting/>;
  }
}

/** This server's address, and in the Android app Change server. */
function ServerSetting() {
  const channel = appChannel();
  // An app that predates the message does not list it, so the page says how to change server instead.
  const features = (globalThis as { temmoAppFeatures?: string[] }).temmoAppFeatures || [];
  return <div className={cn(PAD, "flex flex-col items-start gap-3")}>
    <p className="text-sm">Server <span className="break-all text-muted-foreground">{globalThis.location?.origin}</span></p>
    {channel && (features.includes("change-server")
      ? <Button variant="outline" onClick={() => channel.postMessage(JSON.stringify({ type: "change-server" }))} className="min-h-11">Change server</Button>
      : <p className="text-xs text-muted-foreground">To change server, long-press the Temmo app icon and choose Change server.</p>)}
  </div>;
}

/** One setting's row in its group; a search hides it without losing what is typed in it. */
function Setting({ name, shown, wide, children }: { name: string; shown: boolean; wide: boolean; children: ReactNode }) {
  const ref = useHeldHeight(name + (wide ? " wide" : ""), GUESSED.get(name) ?? 0);
  return <div ref={ref} data-setting={name} hidden={!shown} className="border-border has-[[data-loading]]:min-h-(--held) [:not([hidden])~&]:border-t">{children}</div>;
}

/** A group's heading and its settings. A folded group's heading opens it, and its body mounts the first time it is open or searched. */
function Group({ id, label, shown, count, open, toggle, children }: { id: string; label: string; shown: boolean; count?: string; open?: boolean; toggle?: () => void; children: ReactNode }) {
  const [used, setUsed] = useState(false);
  if (open && !used) setUsed(true);
  const title = "settings-" + id;
  return <section data-settings-group={id} aria-labelledby={title} hidden={!shown} className="flex flex-col gap-2">
    <h2 id={title} data-settings-heading="" tabIndex={-1} className="rounded-md px-1 text-lg font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      {toggle ? <button type="button" aria-expanded={open} aria-controls={title + "-body"} onClick={toggle} className="flex min-h-11 w-full items-center gap-2 rounded-md text-left hover:bg-accent">
        <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", open && "rotate-90")}/>{label}{count && <span className="min-w-0 flex-1 truncate text-sm font-normal text-muted-foreground">{count}</span>}
      </button> : label}
    </h2>
    <div id={title + "-body"} hidden={toggle && !open} className="flex flex-col rounded-xl border">{(!toggle || used) && children}</div>
  </section>;
}

/** How many lessons the picked project has: asked for alone, so the closed group never loads the lessons. */
function useLessonCount(project: string) {
  const [count, setCount] = useState<{ project: string; total: number } | null>(null);
  useEffect(() => {
    let alive = true;
    if (project) void ask<{ total: number }>("/api/lessons?count=1&project=" + encodeURIComponent(project)).then(answer => { if (alive && answer.ok) setCount({ project, total: answer.body.total }); });
    return () => { alive = false; };
  }, [project]);
  return count?.project === project ? `${count.total} in ${project}` : "";
}

export function SettingsPage(props: SettingsProps) {
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState({ id: "" });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [picked, setPicked] = useState("");
  // undefined while the picked project's lessons are not read, null when they could not be.
  const [library, setLibrary] = useState<Library | null | undefined>();
  const box = useRef<HTMLDivElement | null>(null), field = useRef<HTMLInputElement>(null);
  const scroller = useCallback((node: HTMLDivElement) => { box.current = node; return keepScroll(node); }, []);
  const project = picked || props.project || props.projects[0] || "";
  const lessonCount = useLessonCount(project);
  const asked = query.trim(), searching = asked !== "";
  // Account shows when someone is signed in or the page runs in the Android app, which can change server.
  const sections = visibleSections({ closed: props.closed.length, signedIn: Boolean(props.signOut), app: Boolean(appChannel()) }) as Section[];
  const lessons = library?.harnesses.flatMap(harness => harness.lessons) ?? [];
  const found: Record<string, string[]> = searchSections(sections, query, { closed: props.closed, lessons: lessons.map(lessonText) });
  const total = Object.values(found).flat().length;
  const reading = searching && library === undefined && Boolean(project);

  // A group named by the address or the side column opens, and a search that hides it ends.
  const arrive = (id: string) => {
    if (!found[id]) setQuery("");
    setOpen(was => ({ ...was, [id]: true }));
    setTarget({ id });
  };
  const [section, setSection] = useState("");
  if (section !== props.section) {
    setSection(props.section);
    if (props.section) arrive(props.section);
  }
  const { current, look } = useGroupScroll(box, target, Boolean(found[target.id]));
  useEffect(look, [look, query, props.wide]);
  const search = (next: string) => { setQuery(next); if (box.current) box.current.scrollTop = 0; };
  const clear = () => { search(""); field.current?.focus(); };
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); clear(); } };
  const lessonsRead = useCallback((next: Library | null) => setLibrary(next), []);
  const keepLessons = useCallback((rows: Library["harnesses"][number]["lessons"]) => searchItems("lessons", query, rows, lessonText), [query]);
  // A folded group opens by itself while a search shows it; closing it then lasts until the search changes.
  const folded = (id: string) => FOLDED.includes(id) ? { open: open[id + asked] ?? searching, toggle: () => setOpen(was => ({ ...was, [id + asked]: !(was[id + asked] ?? searching) })) } : {};
  const body = (id: string, settings: string[]) => {
    if (id === "lessons") return <div className="flex flex-col gap-4 py-4">
      <label className="flex flex-col gap-1 px-4 text-sm font-medium">Project
        <select value={project} onChange={event => { setLibrary(undefined); setPicked(event.target.value); }} className="min-h-11 w-full max-w-sm rounded-md border bg-background px-2 text-base font-normal md:text-sm">
          {props.projects.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <HarnessLessons project={project} openTask={props.openTask} found={lessonsRead} keep={keepLessons}/>
    </div>;
    if (id === "closed") return <ul className={cn(PAD, "flex flex-col gap-2")}>
      {searchItems("closed", query, props.closed).map((name: string) => <li key={name}><Button variant="outline" className="h-auto min-h-11 w-full justify-start break-all" onClick={() => props.reopen(name)}>Reopen {name}</Button></li>)}
    </ul>;
    return settings.map(name => <Setting key={name} name={name} wide={props.wide} shown={Boolean(found[id]?.includes(name))}><Control name={name} props={props}/></Setting>);
  };
  return <div ref={scroller} data-settings-page="" data-keep-scroll={props.section ? undefined : "settings"} onScroll={look} className="min-h-0 flex-1 overflow-y-auto">
    <div className={cn("flex items-start gap-6 px-3", props.wide && "px-6")}>
      {props.wide && <nav aria-label="Settings groups" className="sticky top-0 w-52 shrink-0 pt-3"><ul className="flex flex-col gap-0.5">
        {sections.filter(([id]) => found[id]).map(([id, label]) => <li key={id}><a href={"#level=settings&section=" + id} aria-current={id === current ? "location" : undefined} className={LINK}
          onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); location.replace(event.currentTarget.href); arrive(id); }}>{label}</a></li>)}
      </ul></nav>}
      <div className="flex min-w-0 max-w-2xl flex-1 flex-col">
        <div role="search" className={cn("sticky top-0 z-5 -mx-1 px-1 py-2", props.wide ? "bg-background" : "bg-sidebar")}>
          <Input ref={field} type="search" aria-label="Search settings" placeholder="Search settings" enterKeyHint="search" autoComplete="off" spellCheck={false} maxLength={100} value={query}
            onChange={event => search(event.target.value)} onKeyDown={escape} className="min-h-11 w-full rounded-md border border-muted-foreground/70 bg-background pl-3 pr-11 text-base md:text-sm [&::-webkit-search-cancel-button]:hidden"/>
          {query && <button type="button" aria-label="Clear search" onClick={clear} className="absolute right-1 top-2 grid size-11 place-items-center rounded-md text-muted-foreground hover:text-foreground"><X aria-hidden className="size-4"/></button>}
          <p role="status" className="sr-only">{!searching || (reading && !total) ? "" : total === 1 ? "1 setting found" : (total || "No") + " settings found"}</p>
        </div>
        {!total && <div className="flex flex-col items-start gap-3 px-1 py-4 text-sm">
          <p>{reading ? "Reading the lessons…" : `No setting matches “${asked}”.${library === null ? " The lessons could not be read, so they were not searched." : ""}`}</p>
          <Button variant="outline" onClick={clear} className="min-h-11">Clear</Button>
        </div>}
        <div className="flex flex-col gap-8 pb-8 pt-1">
          {sections.map(([id, label, settings]) => <Group key={id} id={id} label={label} shown={Boolean(found[id])} count={id === "closed" ? String(props.closed.length) : id === "lessons" ? lessonCount : undefined} {...folded(id)}>{body(id, Object.keys(settings))}</Group>)}
        </div>
      </div>
    </div>
  </div>;
}
