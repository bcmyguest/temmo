"use client";
// The Settings page: every operator setting in plain groups, at its own address (level=settings&section=<id>). Phone: a list of groups, each opening its page; desktop: the list beside the group.
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { ChoiceList } from "@/components/ui/choice-list";
import { cn } from "@/lib/utils";
import { ALERT_LEVELS, readRememberedAlertLevel, rememberAlertLevel, shownAlertLevel } from "@/lib/alert-level";
import { appChannel } from "@/lib/app-push";
import { THEME_LABELS, defaultSection, sectionValue, visibleSections } from "@/lib/settings-sections";
import { AutoMergeSetting } from "./auto-merge";
import { ConcurrencyLimits } from "./concurrency";
import { HarnessLessons } from "./lessons";
import { HostStartsSetting } from "./no-sandbox";
import { PushSettings, type usePushState } from "./push-state";
import { PreviewsSettings } from "./previews";
import { ScheduledJobs } from "./scheduled";
import { FallbacksSettings, LimitActionSetting } from "./settings";

type Section = [string, string];
export type SettingsProps = {
  section: string; wide: boolean; closed: string[]; account?: string;
  // The bell's own state and actions, so the page and the bell never disagree.
  alerts: { level?: string; levelDisabled: boolean; setLevel: (level: string) => void; push: ReturnType<typeof usePushState> };
  // The project whose lessons show first, and every one to pick from.
  project: string; projects: string[];
  navigate: (next: Record<string, unknown>) => void; reopen: (name: string) => void; signOut?: () => void;
  openTask: (project: string, task: string) => void;
};

const ROW = "flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 py-2 text-left text-sm hover:bg-accent focus-visible:-outline-offset-2";
const SIDE = "flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-semibold";
const GROUP = "flex flex-col gap-3 border-t px-4 py-4 first:border-t-0";
// A part whose body brings its own side and bottom padding.
const PART = "flex flex-col gap-2 border-t pt-4 first:border-t-0";
const PART_TITLE = "px-4 text-[0.9375rem] leading-snug font-semibold";

/** The server's alert level, or before the first state frame this browser's last choice, as the bell shows it. */
const alertLevel = (level?: string) => shownAlertLevel(level, readRememberedAlertLevel(globalThis.localStorage));

/** One group's controls. Each mounts only while its group is open, so a closed group makes no request. */
function Group({ id, props }: { id: string; props: SettingsProps }) {
  const { theme, setTheme } = useTheme();
  if (id === "notifications") return <>
    <section aria-label="Phone alerts" className={GROUP}>
      <ChoiceList question="Phone alerts" options={ALERT_LEVELS.map(([, label]) => ({ label }))} value={[ALERT_LEVELS.find(([level]) => level === alertLevel(props.alerts.level))?.[1] || ""]}
        disabled={props.alerts.levelDisabled} onValueChange={next => {
          const level = ALERT_LEVELS.find(([, label]) => label === next[0])?.[0];
          if (!level) return;
          rememberAlertLevel(globalThis.localStorage, level);
          props.alerts.setLevel(level);
        }}/>
      <p className="text-xs text-muted-foreground">Which notifications buzz the phone; every message still reaches the chat.</p>
    </section>
    <section aria-label="This device" className={GROUP}>
      <h3 className="text-[0.9375rem] leading-snug font-semibold">This device</h3>
      <PushSettings push={props.alerts.push}/>
    </section>
  </>;
  if (id === "appearance") return <section aria-label="Appearance" className={GROUP}>
    <ChoiceList question="Theme" options={THEME_LABELS.map(([, label]) => ({ label }))} value={[THEME_LABELS.find(([name]) => name === theme)?.[1] || "System"]}
      onValueChange={next => { const name = THEME_LABELS.find(([, label]) => label === next[0])?.[0]; if (name) setTheme(name); }}/>
  </section>;
  if (id === "agents") return <>
    <section aria-label="Fallback models" className={PART}><h3 className={PART_TITLE}>Fallback models</h3><FallbacksSettings/></section>
    <LimitActionSetting className={GROUP}/>
    <section aria-label="Concurrency limits" className={PART}><h3 className={PART_TITLE}>Concurrency limits</h3><ConcurrencyLimits/></section>
    <HostStartsSetting className={GROUP}/>
  </>;
  if (id === "pull-requests") return <AutoMergeSetting className={GROUP}/>;
  if (id === "previews") return <PreviewsSettings/>;
  if (id === "scheduled") return <ScheduledJobs project="" openRun={(hash: string) => { location.hash = hash.slice(1); }}/>;
  if (id === "lessons") return <LessonsGroup project={props.project} projects={props.projects} openTask={props.openTask}/>;
  if (id === "closed") return <ul className={cn(GROUP, "gap-2")}>
    {props.closed.map(name => <li key={name}><Button variant="outline" className="h-auto min-h-11 w-full justify-start break-all" onClick={() => props.reopen(name)}>Reopen {name}</Button></li>)}
  </ul>;
  return <AccountGroup account={props.account} signOut={props.signOut}/>;
}

/** One project's lessons at a time, as the server stores them. */
function LessonsGroup({ project, projects, openTask }: Pick<SettingsProps, "project" | "projects" | "openTask">) {
  const [chosen, setChosen] = useState("");
  const picked = chosen || project || projects[0] || "";
  return <div className="flex flex-col gap-4 py-4">
    <label className="flex flex-col gap-1 px-4 text-sm font-medium">Project
      <select value={picked} onChange={event => setChosen(event.target.value)} className="min-h-11 w-full max-w-sm rounded-md border bg-background px-2 text-base font-normal md:text-sm">
        {projects.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
    <HarnessLessons project={picked} openTask={openTask}/>
  </div>;
}

/** Who is signed in, this server's address, Sign out, and in the Android app Change server. */
function AccountGroup({ account, signOut }: { account?: string; signOut?: () => void }) {
  const channel = appChannel();
  // An app that predates the message does not list it, so the page says how to change server instead.
  const features = (globalThis as { temmoAppFeatures?: string[] }).temmoAppFeatures || [];
  return <section aria-label="Account" className={cn(GROUP, "items-start")}>
    {account && <p className="text-sm">Signed in as {account}</p>}
    <p className="text-sm">Server <span className="break-all text-muted-foreground">{globalThis.location?.origin}</span></p>
    {signOut && <Button variant="outline" onClick={signOut} className="min-h-11">Sign out</Button>}
    {channel && (features.includes("change-server")
      ? <Button variant="outline" onClick={() => channel.postMessage(JSON.stringify({ type: "change-server" }))} className="min-h-11">Change server</Button>
      : <p className="text-xs text-muted-foreground">To change server, long-press the Temmo app icon and choose Change server.</p>)}
  </section>;
}

/** The groups list: the phone's first screen and the desktop's side column. */
function Groups({ visible, current, props }: { visible: Section[]; current: string; props: SettingsProps }) {
  const { theme } = useTheme();
  const value = (id: string) => sectionValue(id, { alerts: alertLevel(props.alerts.level), theme, closed: props.closed.length });
  return <ul className={props.wide ? "flex flex-col gap-0.5" : "flex flex-col"}>
    {visible.map(([id, label]) => {
      const shown = value(id);
      return <li key={id}>
        <button type="button" data-settings-section={id} aria-current={props.wide && id === current ? "page" : undefined} onClick={() => props.navigate({ level: "settings", section: id })}
          className={props.wide ? SIDE : ROW + " border-b last:border-b-0 rounded-none"}>
          <span className="flex-1 font-medium">{label}</span>
          {shown && <span className="max-w-40 truncate text-xs text-muted-foreground">{shown}</span>}
          {!props.wide && <ChevronRight aria-hidden className="size-4 text-muted-foreground"/>}
        </button>
      </li>;
    })}
  </ul>;
}

export function SettingsPage(props: SettingsProps) {
  // Account shows when someone is signed in or the page runs in the Android app, which can change server.
  const visible = visibleSections({ closed: props.closed.length, account: Boolean(props.signOut) || Boolean(appChannel()) }) as Section[];
  const label = (id: string) => visible.find(([key]) => key === id)?.[1] || "";
  // A desktop shows its first group when no group is named; a phone shows the list, or a group it names.
  const current = visible.some(([id]) => id === props.section) ? props.section : props.wide ? defaultSection(visible) : "";
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(current);
  useEffect(() => {
    // Opening a group puts focus on its heading, and going back to the list on that group's row; the first draw leaves focus alone.
    if (shown.current === current) return;
    if (current) heading.current?.focus({ preventScroll: true });
    else document.querySelector<HTMLElement>(`[data-settings-section="${shown.current}"]`)?.focus();
    shown.current = current;
  }, [current]);
  if (!props.wide && !current) return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-4 pt-2">
    <Groups visible={visible} current={current} props={props}/>
  </div>;
  return <div className={cn("flex min-h-0 flex-1 gap-4 overflow-y-auto px-2 pb-6 pt-2", props.wide && "px-6 pt-4")}>
    {props.wide && <nav aria-label="Settings groups" className="w-52 shrink-0"><Groups visible={visible} current={current} props={props}/></nav>}
    <div className={cn("flex min-w-0 flex-1 flex-col", props.wide && "max-w-2xl")}>
      {!props.wide && <button type="button" onClick={() => props.navigate({ level: "settings" })} className="flex min-h-11 items-center gap-1 self-start rounded-md px-2 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft aria-hidden className="size-4"/>Settings
      </button>}
      <h2 ref={heading} data-settings-heading="" tabIndex={-1} className="px-4 text-lg font-semibold outline-none">{label(current)}</h2>
      {current && <div className="flex flex-col"><Group id={current} props={props}/></div>}
    </div>
  </div>;
}
