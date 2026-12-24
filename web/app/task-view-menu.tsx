"use client";
// The task views as one button on a phone's Tasks tab, where the project's own tabs already stand on top.
import { Check, ChevronDown } from "lucide-react";
import { Menu, MenuContent, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@ui-sdk/react/menu";
import { ITEM, MENU } from "./thread-sidebar";

// Each view draws the button in its own place, so the one the menu opened from can be gone when it closes.
const trigger = () => document.querySelector<HTMLElement>("[data-task-views]");

export function TaskViewMenu({ views, view, setView }: { views: [string, string][]; view: string; setView: (view: string) => void }) {
  const name = views.find(([id]) => id === view)?.[1];
  return <Menu presentation="auto">
    <MenuTrigger data-task-views aria-label={"View: " + name} className="-my-2.5 flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-foreground hover:bg-accent data-open:bg-accent">
      {name}<ChevronDown aria-hidden className="size-4 text-muted-foreground"/>
    </MenuTrigger>
    <MenuContent align="end" finalFocus={trigger} className={MENU}>
      <MenuRadioGroup value={view} onValueChange={(next: unknown) => setView(String(next))}>
        {views.map(([id, label]) => <MenuRadioItem key={id} value={id} closeOnSelect className={ITEM}>
          <span className="flex-1">{label}</span><MenuItemIndicator><Check aria-hidden className="size-3.5"/></MenuItemIndicator>
        </MenuRadioItem>)}
      </MenuRadioGroup>
    </MenuContent>
  </Menu>;
}
