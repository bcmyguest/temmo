"use client";
import { MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ALERT_LEVELS, AlertLevelItems } from "./alert-level";
import { summaryDetail, toolName } from "@/lib/a2ui";
import { bellBadge } from "@/lib/thread-unread";
import { isAlertLevel, readRememberedAlertLevel, rememberAlertLevel, shownAlertLevel } from "@/lib/alert-level";
import { pushText, usePushState } from "./push-state";

// Decisions the bell lists before pointing at their page.
const BELL_ITEMS = 5;

// Header bell: one Notifications menu with the browser push state, its actions, and the phone alert level.
// level is the server's stored level; undefined before the first state frame, so the last choice shows instead.
/** One line for a pending decision: the approval's title and detail, the suspension's title, or the question itself. */
function decisionText(item) {
  if (item.kind === "Review") return "Build to review: " + item.task.title;
  if (item.approval?.questions) return item.approval.questions[0]?.question || "Question";
  if (item.approval) return ["Permission · " + toolName(item.approval.tool), summaryDetail(item.approval)].filter(Boolean).join(" · ");
  if (item.suspension) return item.suspension.title || item.suspension.prompt || "Run waits to resume";
  const lines = String(item.body || "").split("\n").map(line => line.trim()).filter(line => line && !/^(Question from|Reply in this topic)/.test(line));
  return (lines[0] || "Question").replace(/^IMPORTANT, the agent waits for this answer:\s*/, "");
}

/** The one bell: pending decisions from every project with their count, then this browser's push and alert controls. */
// On a phone the trigger is concealed: Menu, the `opener`, opens it and gets focus back.
export function NotifyToggle({ level, levelDisabled = false, setLevel, decisions = [], unread = 0, now = 0, openInbox, open, onOpenChange, opener }) {
  const { state, busy, app, enable, disable, test } = usePushState();
  const { label, hint, Icon } = pushText(state, app.current);
  // The server's level wins; before the first state frame (and after a deploy reload) this browser's last choice shows.
  const shown = shownAlertLevel(level, readRememberedAlertLevel(globalThis.localStorage));
  const choose = next => {
    if (!isAlertLevel(next)) return;
    rememberAlertLevel(globalThis.localStorage, next);
    setLevel?.(next);
  };
  const alerts = ALERT_LEVELS.find(([id]) => id === shown)?.[1] || "All";
  const pending = decisions.filter(item => !(item.expiresAt && item.expiresAt < now));
  const count = pending.length;
  // Unread threads (docs/threads.md "Unread") count beside the decisions, capped at 99+.
  const unreadText = unread ? unread + (unread === 1 ? " unread thread" : " unread threads") + " · " : "";
  const summary = (count ? count + " waiting on you · " : "") + unreadText + "Notifications: " + label + " · phone alerts " + alerts;
  const refocus = event => { event.preventDefault(); opener()?.focus(); };
  return <DropdownMenu open={open} onOpenChange={onOpenChange}>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size={count || unread ? "default" : "icon"} aria-label={summary} title={summary} data-state-push={state} data-decisions={count} disabled={levelDisabled} {...(opener && { "aria-hidden": true, tabIndex: -1 })}
        className={cn((count > 0 || unread > 0) && "gap-1 px-2", count > 0 && "text-primary")}>
        <Icon/>{count > 0 && <span className="text-xs font-semibold tabular-nums">{count}</span>}{unread > 0 && <span data-unread-threads className="flex items-center gap-0.5 text-xs font-semibold tabular-nums" aria-hidden><MessagesSquare aria-hidden className="size-3.5"/>{bellBadge(unread)}</span>}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" side="top" className="w-80 max-w-[calc(100vw-1rem)]" onCloseAutoFocus={opener && refocus}>
      <DropdownMenuLabel>{count ? "Waiting on you · " + count : "Nothing waits on you"}</DropdownMenuLabel>
      {unread > 0 && <DropdownMenuLabel>{bellBadge(unread) + (unread === 1 ? " unread thread" : " unread threads")}</DropdownMenuLabel>}
      {pending.slice(0, BELL_ITEMS).map(item => <DropdownMenuItem key={item.project + ":" + item.key} onSelect={() => openInbox?.()} className="flex-col items-start gap-0.5">
        <span className="line-clamp-2 w-full text-sm [overflow-wrap:anywhere]">{decisionText(item)}</span>
        <span className="text-xs text-muted-foreground">{[item.project, item.agentName || item.from].filter(Boolean).join(" · ")}</span>
      </DropdownMenuItem>)}
      {openInbox && <DropdownMenuItem onSelect={openInbox} className="font-medium text-primary">
        {count > BELL_ITEMS ? "All " + count + " in Decisions" : "Open Decisions"}
      </DropdownMenuItem>}
      <DropdownMenuSeparator/>
      <DropdownMenuLabel>{app.current ? "App push" : "Browser push"} · {label}</DropdownMenuLabel>
      <DropdownMenuSeparator/>
      {state === "off" && <DropdownMenuItem disabled={busy} onSelect={enable}>Turn on</DropdownMenuItem>}
      {state === "on" && <>
        <DropdownMenuItem disabled={busy} onSelect={test}>Send test</DropdownMenuItem>
        <DropdownMenuItem disabled={busy} onSelect={disable}>Turn off</DropdownMenuItem>
      </>}
      {hint && <p className="px-2 py-1.5 text-xs text-muted-foreground">{hint}</p>}
      <AlertLevelItems level={shown} set={choose}/>
    </DropdownMenuContent>
  </DropdownMenu>;
}
