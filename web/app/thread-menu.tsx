"use client";
// A thread row's ... menu: rename, pin, the stored status, and the watch entry.
import { Ellipsis } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import type { ThreadRow } from "@/lib/thread-groups";
import { ITEM, MENU, SEP } from "./menu-classes";
import { ThreadAddress } from "./thread-agent-line";
import type { ThreadAction } from "./thread-sidebar";
import { WatchMenuItem } from "./thread-watch-menu";

/** A thread's actions: rename, pin, the stored status the operator sets, and the watch entry. */
export function ThreadMenu({ row, label, act, rename, disabled, project, now }: { row: ThreadRow; label: string; act: ThreadAction; rename: (row: ThreadRow) => void; disabled?: boolean; project: string; now: number }) {
  const status = row.status || "active";
  const set = (next: string, done: string) => act("status", row.id, { status: next }, done);
  return <Menu presentation="auto">
    <MenuTrigger aria-label={"Thread actions for " + label} data-thread-menu={row.id} disabled={disabled}
      className="mt-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground data-open:bg-sidebar-accent max-md:mt-0 max-md:size-11">
      <Ellipsis aria-hidden className="size-3.5"/>
    </MenuTrigger>
    <MenuContent align="end" className={MENU}>
      <ThreadAddress row={row}/>
      <MenuItem className={ITEM} onSelect={() => rename(row)}>Rename…</MenuItem>
      <MenuItem className={ITEM} onSelect={() => act("pin", row.id, { pinned: !row.pinned }, row.pinned ? "Unpinned" : "Pinned")}>{row.pinned ? "Unpin" : "Pin"}</MenuItem>
      <WatchMenuItem project={project} thread={row.id} agents={row.agents} now={now}/>
      <MenuSeparator className={SEP}/>
      {(status === "snoozed" || status === "settled") && <MenuItem className={ITEM} onSelect={() => set("active", "Marked active")}>Mark active</MenuItem>}
      {status !== "settled" && status !== "archived" && <MenuItem className={ITEM} onSelect={() => set("settled", "Settled")}>Settle</MenuItem>}
      {status !== "snoozed" && status !== "archived" && <MenuItem className={ITEM} onSelect={() => set("snoozed", "Snoozed")}>Snooze</MenuItem>}
      {status === "archived" ? <MenuItem className={ITEM} onSelect={() => set("active", "Unarchived")}>Unarchive</MenuItem>
        : <MenuItem className={ITEM} onSelect={() => set("archived", "Archived")}>Archive</MenuItem>}
    </MenuContent>
  </Menu>;
}
