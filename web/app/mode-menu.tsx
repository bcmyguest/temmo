"use client";
// The mode menu on a runner-owned permission card: "Mode: supervised ▾", sent as /mode; the card keeps its request open.
import { useState } from "react";
import { Check, CheckCheck, ChevronDown } from "lucide-react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { ALLOW_AND_AUTO_LABEL, AUTO, cardModes, offersAllowAndAuto } from "@/lib/approval-mode";
import { cn } from "@/lib/utils";

const TRIGGER = "inline-flex h-11 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-3 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-open:bg-muted sm:h-7 sm:px-2.5 dark:border-input dark:bg-input/30";
const ITEM = "flex min-h-11 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 outline-none focus-visible:-outline-offset-2 data-disabled:cursor-not-allowed data-disabled:opacity-50 data-highlighted:bg-accent aria-[current]:picked aria-[current]:opacity-100 sm:min-h-9";

export type ModeControl = { address: string; current: string; place: string };
type Mode = { value: string; summary: string };

/** The session's permission-mode menu. It names the mode the runner's record holds, and a mode asked for beside it until the runner answers. setMode resolves true once the runner changed the mode. Null when /mode offers nothing. */
export function ModeMenu({ harness, control, disabled, setMode, allow }: {
  harness: string; control: ModeControl; disabled?: boolean;
  setMode: (mode: string) => Promise<boolean>; allow?: () => void;
}) {
  // Only while its request is open; the mode in force is always the runner's own word.
  const [asked, setAsked] = useState("");
  const current = control.current, waiting = asked === current ? "" : asked;
  const pick = async (mode: string) => {
    setAsked(mode);
    try { return await setMode(mode); } finally { setAsked(""); }
  };
  const modes: Mode[] = cardModes(harness, control);
  if (!modes.length) return null;
  const allowAuto = allow && offersAllowAndAuto(modes, current);
  return <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
    <span role="status" className="text-sm empty:hidden">{waiting && "Changing to " + waiting + "…"}</span>
    <Menu presentation="auto">
    <MenuTrigger className={TRIGGER} disabled={disabled || Boolean(asked)} aria-label={"Permission mode: " + current + ". Change it"}>
      Mode: {current}<ChevronDown aria-hidden className="size-3.5"/>
    </MenuTrigger>
    <MenuContent align="end" className="z-50 max-h-(--available-height) w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl bg-popover p-1 text-sm text-popover-foreground shadow-raised outline-none">
      <MenuGroup>
        <MenuGroupLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Permission mode · this session</MenuGroupLabel>
        {modes.map(mode => <MenuItem key={mode.value} value={mode.value} className={ITEM} disabled={mode.value === current}
          aria-current={mode.value === current || undefined} onSelect={() => { void pick(mode.value); }}>
          <Check aria-hidden className={cn("mt-0.5 size-4 shrink-0", mode.value !== current && "invisible")}/>
          <span className="flex min-w-0 flex-1 flex-col"><span className="font-medium">{mode.value}</span>
            <span className="text-xs text-muted-foreground">{mode.summary}</span></span>
        </MenuItem>)}
      </MenuGroup>
      {allowAuto && <>
        <MenuSeparator className="my-1 h-px bg-border"/>
        <MenuItem value="allow-auto" className={ITEM} onSelect={() => { void pick(AUTO).then(changed => { if (changed) allow(); }); }}>
          <CheckCheck aria-hidden className="mt-0.5 size-4 shrink-0"/>
          <span className="flex min-w-0 flex-1 flex-col"><span className="font-medium">{ALLOW_AND_AUTO_LABEL}</span>
            <span className="text-xs text-muted-foreground">Allow this request, then the harness&apos;s reviewer answers the next ones</span></span>
        </MenuItem>
      </>}
    </MenuContent>
  </Menu></span>;
}
