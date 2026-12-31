"use client";
// The Settings page: every operator setting in plain groups, at its own address (level=settings&section=<id>). Phone: a list of groups, each opening its page; desktop: the list beside the group.
import { useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { ChoiceList } from "@/components/ui/choice-list";
import { cn } from "@/lib/utils";
import { ALERT_LEVELS } from "@/lib/alert-level";
import { THEME_LABELS, defaultSection, sectionValue, visibleSections } from "@/lib/settings-sections";

type Section = [string, string];
import { AutoMergeSetting } from "./auto-merge";
import { ConcurrencyLimits } from "./concurrency";
import { HarnessLessons } from "./lessons";
import { HostStartsSetting } from "./no-sandbox";
import { PushSettings } from "./push-state";
import { appChannel } from "@/lib/app-push";
import { PreviewsSettings } from "./previews";
import { ScheduledJobs } from "./scheduled";
import { FallbacksSettings, LimitActionSetting } from "./settings";

export type SettingsProps = {
  section: string; wide: boolean; closed: string[]; account?: string;
  alerts: string; alertsDisabled: boolean; setAlerts: (level: string) => void;
  navigate: (next: Record<string, unknown>) => void; reopen: (name: string) => void; signOut?: () => void;
  openTask: (project: string, task: string) => void;
};

const ROW = "flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 py-2 text-left text-sm hover:bg-accent focus-visible:-outline-offset-2";
const SIDE = "flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-semibold";
const GROUP = "flex flex-col gap-3 border-t px-4 py-4 first:border-t-0";

/** One group's controls. Each mounts only while its group is open, so a closed group makes no request. */
function Group({ id, props }: { id: string; props: SettingsProps }) {
  const { theme, setTheme } = useTheme();
  if (id === "notifications") return <section aria-label="Notifications" className={GROUP}>
    <ChoiceList question="Phone alerts" options={ALERT_LEVELS.map(([, label]) => ({ label }))} value={[ALERT_LEVELS.find(([level]) => level === props.alerts)?.[1] || ""]}
      disabled={props.alertsDisabled} onValueChange={next => { const level = ALERT_LEVELS.find(([, label]) => label === next[0])?.[0]; if (level) props.setAlerts(level); }}/>
    <PushSettings/>
    <p className="text-xs text-muted-foreground">Which notifications buzz the phone; every message still reaches the chat.</p>
  </section>;
  if (id === "appearance") return <section aria-label="Appearance" className={GROUP}>
    <ChoiceList question="Theme" options={THEME_LABELS.map(([, label]) => ({ label }))} value={[THEME_LABELS.find(([name]) => name === theme)?.[1] || "System"]}
      onValueChange={next => { const name = THEME_LABELS.find(([, label]) => label === next[0])?.[0]; if (name) setTheme(name); }}/>
  </section>;
  if (id === "agents") return <>
    <FallbacksSettings/>
    <LimitActionSetting className={GROUP}/>
    <section aria-label="Concurrency limits" className={GROUP}><ConcurrencyLimits/></section>
    <HostStartsSetting className={GROUP}/>
  </>;
  if (id === "pull-requests") return <AutoMergeSetting className={GROUP}/>;
  if (id === "previews") return <PreviewsSettings/>;
  if (id === "scheduled") return <div className="pt-1"><ScheduledJobs project="" openRun={(hash: string) => { location.hash = hash.slice(1); }}/></div>;
  if (id === "lessons") return <div className="pt-1"><HarnessLessons project="" openTask={props.openTask}/></div>;
  if (id === "closed") return <ul className={cn(GROUP, "flex-col gap-1")}>
    {props.closed.map(name => <li key={name}><Button variant="outline" className="h-auto min-h-11 w-full justify-start break-all" onClick={() => props.reopen(name)}>Reopen {name}</Button></li>)}
  </ul>;
  return <AccountGroup account={props.account} signOut={props.signOut}/>;
}

/** Who is signed in, this server's address, Sign out, and in the Android app Change server. */
function AccountGroup({ account, signOut }: { account?: string; signOut?: () => void }) {
  const channel = appChannel();
  // An app that predates the message does not list it, so the page says how to change server instead.
  const features = (globalThis as { temmoAppFeatures?: string[] }).temmoAppFeatures || [];
  return <section aria-label="Account" className={cn(GROUP, "flex-col items-start")}>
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
  const value = (id: string) => sectionValue(id, { alerts: props.alerts, theme, closed: props.closed.length });
  return <ul className={props.wide ? "flex flex-col gap-0.5" : "flex flex-col"}>
    {visible.map(([id, label]) => {
      const shown = value(id);
      return <li key={id}>
        <button type="button" aria-current={props.wide && id === current ? "page" : undefined} onClick={() => props.navigate({ level: "settings", section: id })}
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
  const seen = useRef(false);
  useEffect(() => {
    // Moving to another group puts focus on its heading; the first draw leaves focus where it was.
    if (seen.current) heading.current?.focus({ preventScroll: true });
    seen.current = true;
  }, [current]);
  if (!props.wide && !current) return <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-4 pt-2">
    <h1 ref={heading} data-settings-heading="" tabIndex={-1} className="px-3 text-lg font-semibold outline-none">Settings</h1>
    <Groups visible={visible} current={current} props={props}/>
  </div>;
  return <div className={cn("flex min-h-0 flex-1 gap-4 overflow-y-auto px-2 pb-6 pt-2", props.wide && "px-6 pt-4")}>
    {props.wide && <nav aria-label="Settings groups" className="w-52 shrink-0"><Groups visible={visible} current={current} props={props}/></nav>}
    <div className="flex min-w-0 flex-1 flex-col">
      {!props.wide && <button type="button" onClick={() => props.navigate({ level: "settings" })} className="flex min-h-11 items-center gap-1 self-start rounded-md px-2 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft aria-hidden className="size-4"/>Settings
      </button>}
      <h1 ref={heading} data-settings-heading="" tabIndex={-1} className="px-3 pb-2 text-lg font-semibold outline-none">{label(current)}</h1>
      {current && <Group id={current} props={props}/>}
    </div>
  </div>;
}
