"use client";
// The AFK control in the header of the screen shown: the mode agents follow now, why, and the operator's override.
// The sidebar itself is thread-sidebar.tsx.
import { useId, useRef } from "react";
import { Coffee, Hand, Monitor, Moon, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AUTO_SCOPE_VALUES } from "@/lib/composer-actions";
import { AWAY_CHOICES, IDLE_CHOICES, SOURCES, afkLabel, afkReason, afkSource, awayChoice } from "@/lib/afk-state";

export const AWAY_STATES = { off: "Off", on: "On", quiet: "Quiet", auto: "Auto" };
const ICONS = { off: Monitor, on: Coffee, quiet: VolumeX, auto: Moon };

const Choice = ({ value, label, detail }) =>
  <DropdownMenuRadioItem value={value} className="min-h-11 items-start md:min-h-8">
    <span className="flex min-w-0 flex-col"><span>{label}</span><span className="text-xs text-muted-foreground">{detail}</span></span>
  </DropdownMenuRadioItem>;

// A phone's chat conceals the trigger and a narrow column hides it; the chat's own menu, `opener`, then opens this one and gets focus back.
export function AfkToggle({ mode, scope, afk, now, disabled, set, open, onOpenChange, opener, concealed, compact }) {
  const Icon = ICONS[mode] ?? Monitor;
  const label = afkLabel(mode, scope, afk);
  const held = afk?.why === "manual";
  const source = afkSource(mode, afk);
  const away = awayChoice(mode, scope, afk);
  const pickSource = next => {
    if (next === source) return;
    if (next === "automatic") set({ clear: true }, "AFK follows the terminal");
    else if (next === "present") set({ mode: "off" }, "Held present");
    else set({ mode: away.mode, ...(away.scope ? { scope: away.scope } : {}) }, "Held away");
  };
  const pickAway = next => {
    const { idle, ...policy } = { ...away, ...next };
    const picked = { mode: policy.mode, ...(policy.mode === "auto" ? { scope: policy.scope ?? "risky" } : {}) };
    if (source === "away") set(picked, "Held away");
    else set({ away: { ...picked, idle } }, "Away setting saved");
  };
  // The reason shows beside the chip where the header has room (a session's has none); a phone reads it first in the menu.
  const reason = afk && !compact ? afkReason(afk, now) : "", reasonId = useId(), trigger = useRef(null);
  const refocus = event => {
    if (!concealed && trigger.current?.checkVisibility({ visibilityProperty: true })) return;
    event.preventDefault();
    opener()?.focus();
  };
  return <DropdownMenu open={open} onOpenChange={onOpenChange}>
    {reason && <span id={reasonId} data-away-reason className="min-w-0 truncate text-xs text-muted-foreground max-lg:hidden @max-[44rem]:hidden">{reason}</span>}
    <DropdownMenuTrigger asChild>
      <Button ref={trigger} data-away-control {...(concealed && { "aria-hidden": true, tabIndex: -1 })} aria-describedby={reason ? reasonId : undefined} variant="outline" size="sm" className={cn("h-8 max-w-60 shrink-0 max-md:max-w-30 transition-colors max-md:order-1 max-md:h-11 max-md:min-w-11 max-md:gap-1.5 min-[360px]:max-md:px-2.5 gap-1 px-2 md:@max-[16rem]:invisible md:@max-[16rem]:absolute md:@max-[16rem]:right-3",
        compact && mode === "off" && "md:@max-[35rem]:invisible md:@max-[35rem]:absolute md:@max-[35rem]:right-3")} aria-label={`${label}${held ? ", held" : ""}. AFK settings`} disabled={disabled}>
        <Icon/><span className={cn("min-w-0 truncate text-xs", compact && "@max-[35rem]:hidden")}><span className="max-md:hidden">{label}</span><span className="md:hidden">{label.split(", ")[0]}</span></span>{held && <Hand aria-hidden="true" className={cn("size-3 text-muted-foreground", compact && "@max-[35rem]:hidden")}/>}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-1rem)]" onCloseAutoFocus={opener && refocus}>
      <DropdownMenuLabel className="flex flex-col gap-0.5">
        <span>{label} · all projects</span>
        <span className="text-xs font-normal text-muted-foreground">{afkReason(afk, now)}</span>
      </DropdownMenuLabel>
      <DropdownMenuSeparator/>
      <DropdownMenuRadioGroup aria-label="Where you are" value={source} onValueChange={pickSource}>
        {SOURCES.map(([value, name, detail]) => <Choice key={value} value={value} label={name} detail={detail}/>)}
      </DropdownMenuRadioGroup>
      {source !== "present" && <>
        <DropdownMenuSeparator/>
        <DropdownMenuLabel>While away, agents</DropdownMenuLabel>
        <DropdownMenuRadioGroup aria-label="While away, agents" value={away.mode} onValueChange={next => next !== away.mode && pickAway({ mode: next })}>
          {AWAY_CHOICES.map(([value, name, detail]) => <Choice key={value} value={value} label={name} detail={detail}/>)}
        </DropdownMenuRadioGroup>
        {away.mode === "auto" && <>
          <DropdownMenuSeparator/>
          <DropdownMenuLabel>Agents answer themselves</DropdownMenuLabel>
          <DropdownMenuRadioGroup aria-label="Agents answer themselves" value={away.scope} onValueChange={next => next !== away.scope && pickAway({ mode: "auto", scope: next })}>
            {AUTO_SCOPE_VALUES.map(item => <Choice key={item.value} value={item.value} label={item.value} detail={item.summary}/>)}
          </DropdownMenuRadioGroup>
        </>}
      </>}
      {source === "automatic" && <>
        <DropdownMenuSeparator/>
        <DropdownMenuLabel>Away after no terminal prompt for</DropdownMenuLabel>
        <DropdownMenuRadioGroup aria-label="Away after no terminal prompt for" value={String(away.idle)} onValueChange={next => Number(next) !== away.idle && pickAway({ mode: away.mode, idle: Number(next) })}>
          {[...new Set([...IDLE_CHOICES, away.idle])].sort((a, b) => a - b).map(minutes => <DropdownMenuRadioItem key={minutes} value={String(minutes)} className="min-h-11 md:min-h-8">{minutes} minutes</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}
