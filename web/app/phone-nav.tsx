"use client";
// The phone's bottom bar: the same four buttons on every screen but a chat, under a row of projects. Hidden from md up, where the sidebar holds them.
import { useEffect, useState, type ReactNode } from "react";
import { Folders, House, Inbox, Settings2 } from "lucide-react";
import { SidebarMenu, sidebarProject, type SidebarProps } from "./thread-sidebar";
import { CountBadge, ProjectRow } from "./project-row";

const TAB = "relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 active:bg-sidebar-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground";
const MENU_TAB = TAB + " data-open:bg-sidebar-accent data-open:text-foreground";
const TEXT_BOX = "textarea, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=file], [type=range])";

/** True while a text box has focus, when a phone's keyboard needs the room. */
function useTyping() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const read = () => setTyping(Boolean(document.activeElement?.matches(TEXT_BOX)));
    // A tap that takes focus off the box is still under way, and the bar must not appear under it.
    let frame = 0;
    const left = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    document.addEventListener("focusin", read);
    document.addEventListener("focusout", left);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("focusin", read); document.removeEventListener("focusout", left); };
  }, []);
  return typing;
}

function Tab({ label, name, icon, current, onClick, children }: { label: string; name?: string; icon: ReactNode; current: boolean; onClick: () => void; children?: ReactNode }) {
  return <button type="button" data-phone-tab={label} aria-label={name} aria-current={current ? "page" : undefined} onClick={onClick} className={TAB}>
    <span className="relative">{icon}{children}</span>
    <span>{label}</span>
  </button>;
}

export function PhoneNav({ sidebar }: { sidebar: SidebarProps }) {
  const { selected, navigate, decisions } = sidebar;
  const typing = useTyping();
  const project = sidebarProject(sidebar.data, selected);
  const { level } = selected;
  const here = level === "inbox" ? "Decisions" : level === "projects" || project ? "Projects" : "Home";
  const projects = () => navigate({ level: "projects", current: project });
  if (typing) return null;
  return <div className="flex shrink-0 flex-col bg-sidebar pb-[env(safe-area-inset-bottom)] text-sidebar-foreground md:hidden">
    {(project || level === "home" || level === "progress") && <ProjectRow sidebar={sidebar} project={project} more={projects}/>}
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
