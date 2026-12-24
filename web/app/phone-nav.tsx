"use client";
// The phone's bottom bar: the same four buttons on every screen. A project's pages stand right above it, topped by the live threads in a chat and by a row of projects elsewhere. Hidden from md up, where the sidebar holds them.
import { useEffect, useState, type ReactNode } from "react";
import { Folders, House, Inbox, Settings2 } from "lucide-react";
import { SidebarMenu, sidebarProject, type SidebarProps } from "./thread-sidebar";
import { CountBadge, ProjectRow } from "./project-row";
import { ProjectPages } from "./project-tabs";
import { LiveLine } from "./live-line";

const TAB = "relative flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center rounded-md text-[0.6875rem] text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 active:bg-sidebar-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground";
const MENU_TAB = TAB + " data-open:bg-sidebar-accent data-open:text-foreground";
const TEXT_BOX = "textarea, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=file], [type=range])";

// More than a browser's own toolbars take, less than any keyboard.
const KEYBOARD = 120;
// The tallest window seen at each width, which is the height without a keyboard.
const tallest = new Map<number, number>();

function keyboardOpen() {
  const view = window.visualViewport;
  // Scale undoes a pinch zoom, which also shrinks the visible part.
  const height = view ? view.height * view.scale : window.innerHeight, full = Math.max(height, tallest.get(window.innerWidth) || 0);
  tallest.set(window.innerWidth, full);
  return full - height > KEYBOARD && Boolean(document.activeElement?.matches(TEXT_BOX));
}

/** True while the on-screen keyboard is up for a text box; closing it with the box still focused reads false. */
function useKeyboard() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const read = () => setOpen(keyboardOpen());
    // A tap that takes focus off the box is still under way, and the bar must not appear under it.
    let frame = 0;
    const left = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    const view = window.visualViewport || window;
    read();
    view.addEventListener("resize", read);
    document.addEventListener("focusin", read);
    document.addEventListener("focusout", left);
    return () => { cancelAnimationFrame(frame); view.removeEventListener("resize", read); document.removeEventListener("focusin", read); document.removeEventListener("focusout", left); };
  }, []);
  return open;
}

function Tab({ label, name, icon, current, onClick, children }: { label: string; name?: string; icon: ReactNode; current: boolean; onClick: () => void; children?: ReactNode }) {
  return <button type="button" data-phone-tab={label} aria-label={name} aria-current={current ? "page" : undefined} onClick={onClick} className={TAB}>
    <span className="relative">{icon}{children}</span>
    <span>{label}</span>
  </button>;
}

export function PhoneNav({ sidebar, chat = false }: { sidebar: SidebarProps; chat?: boolean }) {
  const { selected, navigate, decisions, counts } = sidebar;
  const keyboard = useKeyboard();
  const project = sidebarProject(sidebar.data, selected);
  const { level } = selected;
  const here = level === "inbox" ? "Decisions" : level === "projects" || project ? "Projects" : "Home";
  const projects = () => navigate({ level: "projects", current: project, ...(chat && { from: "chat" }) });
  if (keyboard) return null;
  return <div className="flex shrink-0 flex-col bg-sidebar pb-[env(safe-area-inset-bottom)] text-sidebar-foreground md:hidden">
    {/* A chat keeps this row's height for its messages; being on top, it moves nothing below it. */}
    {!chat && (project || level === "home" || level === "progress") && <ProjectRow sidebar={sidebar} project={project} more={projects}/>}
    {/* Above the project's menu, so the menu and the bar keep their place with and without it. */}
    {chat && <LiveLine sidebar={sidebar}/>}
    {project && <ProjectPages project={project} selected={selected} tasks={counts.tasks} navigate={navigate}/>}
    <nav aria-label="Sections" className="flex gap-1 px-1 shadow-[0_-1px_0_var(--sidebar-border)]">
      <Tab label="Home" current={here === "Home"} onClick={() => navigate({ level: "home" })} icon={<House aria-hidden className="size-5"/>}/>
      <Tab label="Decisions" name={decisions > 0 ? `Decisions, ${decisions} waiting on you` : undefined} current={here === "Decisions"} onClick={() => navigate({ level: "inbox" })} icon={<Inbox aria-hidden className="size-5"/>}>
        {/* Home says the count in its own Waiting on you line. */}
        {decisions > 0 && level !== "home" && <CountBadge count={decisions} className="absolute -right-3 -top-1.5"/>}
      </Tab>
      <Tab label="Projects" current={here === "Projects"} onClick={projects} icon={<Folders aria-hidden className="size-5"/>}/>
      <SidebarMenu {...sidebar} placement={{ trigger: MENU_TAB, side: "top", align: "end", children: <><Settings2 aria-hidden className="size-5"/><span>Menu</span></> }}/>
    </nav>
  </div>;
}
