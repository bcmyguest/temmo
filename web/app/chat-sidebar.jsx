"use client";
// The AFK switch in the thread sidebar's footer; the sidebar itself is thread-sidebar.tsx.
import { Coffee, Monitor, Sparkles, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AUTO_SCOPE_VALUES } from "@/lib/composer-actions";

const AFK_MODES = [["off", "Off", Monitor], ["on", "On", Coffee], ["quiet", "Quiet", VolumeX], ["auto", "Auto choose", Sparkles]];

// Operator away mode, broadcast to every project's agents; auto also shows which questions agents answer themselves.
export function AfkToggle({ mode, scope = "risky", disabled, set }) {
  const Icon = AFK_MODES.find(([id]) => id === mode)?.[2] || Monitor;
  const shown = mode === "auto" ? "auto " + scope : mode;
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant={mode === "off" ? "ghost" : "secondary"} size="sm" aria-label={"AFK mode: " + shown} title={"AFK mode: " + shown} disabled={disabled}>
        <Icon/><span className="text-xs">{mode === "off" ? "AFK" : "AFK " + shown}</span>
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-72">
      <DropdownMenuLabel>AFK mode · all projects</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={mode} onValueChange={next => next !== mode && set(next)}>
        {AFK_MODES.map(([id, label, ItemIcon]) => <DropdownMenuRadioItem key={id} value={id}><ItemIcon/>{label}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
      {mode === "auto" && <>
        <DropdownMenuSeparator/>
        <DropdownMenuLabel>Agents answer themselves</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={scope} onValueChange={next => next !== scope && set("auto", next)}>
          {AUTO_SCOPE_VALUES.map(item => <DropdownMenuRadioItem key={item.value} value={item.value} className="items-start">
            <span className="flex min-w-0 flex-col"><span>{item.value}</span><span className="text-xs text-muted-foreground">{item.summary}</span></span>
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}
