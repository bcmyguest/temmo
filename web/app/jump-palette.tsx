"use client";
// The jump palette: Ctrl or Cmd J on a desktop, and a search sheet on the phone. Lists every project's threads ranked by
// what they need (the server's attention count, then failed, done, idle); typing matches project, title, branch and #PR.
import { useMemo, useState, type KeyboardEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Input } from "@ui-sdk/react/input";
import { cn } from "@/lib/utils";
import { JUMP_GROUPS, jumpRank, type JumpGroup, type JumpRow } from "@/lib/jump-palette";

const DIALOG = "m-auto flex max-h-[85dvh] w-[min(36rem,calc(100vw-1rem))] flex-col gap-2 rounded-xl bg-popover p-3 text-sm text-popover-foreground shadow-raised outline-none backdrop:bg-black/40";
const ITEM = "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-accent focus-visible:outline-2 data-[active=true]:bg-accent max-md:min-h-11";

export function JumpPalette({ rows, now, open, onOpenChange, choose }: {
  rows: JumpRow[]; now: number; open: boolean; onOpenChange: (open: boolean) => void; choose: (row: JumpRow) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const ranked = useMemo(() => jumpRank(query, rows, now), [query, rows, now]);
  const current = Math.min(active, Math.max(ranked.length - 1, 0));
  const close = (next: boolean) => {
    if (!next) { setQuery(""); setActive(0); }
    onOpenChange(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(index => ranked.length ? (index + step + ranked.length) % ranked.length : 0);
    } else if (event.key === "Enter" && ranked[current]) {
      event.preventDefault();
      choose(ranked[current].row);
    }
  };
  return <Dialog open={open} onOpenChange={close} presentation="auto">
    <DialogContent className={DIALOG}>
      <DialogTitle className="text-base font-semibold">Jump to a thread</DialogTitle>
      <DialogDescription className="text-xs text-muted-foreground">Threads in every project, most urgent first. Type a project, title, branch or #PR.</DialogDescription>
      <Input name="jump" aria-label="Search threads" autoComplete="off" value={query} placeholder="Search threads" role="combobox" aria-expanded="true" aria-controls="jump-results"
        aria-activedescendant={ranked[current] ? "jump-" + ranked[current].row.thread.id : undefined}
        onChange={event => { setQuery(event.currentTarget.value); setActive(0); }} onKeyDown={onKeyDown}
        className="min-h-9 rounded-md border bg-background px-2 text-sm max-md:min-h-11"/>
      <ul id="jump-results" role="listbox" aria-label="Threads" className="flex min-h-0 flex-col overflow-y-auto">
        {ranked.length === 0 && <li className="px-2 py-4 text-muted-foreground">No thread matches.</li>}
        {JUMP_GROUPS.map(([group, label]) => {
          const items = ranked.map((item, index) => ({ ...item, index })).filter(item => item.group === group);
          return items.length ? <li key={group} role="presentation" className="flex flex-col">
            <span className="px-2 pt-2 text-xs font-medium text-muted-foreground">{label}</span>
            <ul role="presentation" className="flex flex-col">
              {items.map(item => <JumpItem key={item.row.project + item.row.thread.id} item={item.row} group={group} selected={item.index === current}
                onHover={() => setActive(item.index)} choose={() => choose(item.row)}/>)}
            </ul>
          </li> : null;
        })}
      </ul>
    </DialogContent>
  </Dialog>;
}

function JumpItem({ item, group, selected, onHover, choose }: { item: JumpRow; group: JumpGroup; selected: boolean; onHover: () => void; choose: () => void }) {
  const title = item.thread.title || item.thread.branch || item.thread.id;
  const pr = (item.thread.prs || []).find(entry => entry.number !== undefined);
  return <li role="presentation">
    <div id={"jump-" + item.thread.id} role="option" aria-selected={selected} data-active={selected} data-jump-thread={item.thread.id} data-group={group}
      onMouseEnter={onHover} onClick={choose} className={cn(ITEM)}>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{item.project}</span>
      {pr && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">#{pr.number}</span>}
      {item.attention > 0 && <span className="shrink-0 text-xs font-medium tabular-nums text-primary">{item.attention}</span>}
    </div>
  </li>;
}
