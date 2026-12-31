"use client";
import { useState } from "react";
import { ChevronRight, CircleDot, CircleHelp, CornerLeftUp, LoaderCircle, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { elsewhereLabel, waitingElsewhere } from "@/lib/attention";
import { STATE_CHIP, STATE_DOT, STATE_LABELS, isOpenGroup, listedGroups, sessionState, sessionTree, stillWorking } from "@/lib/session-state";
import { deadSplit } from "@/lib/session-dead";
import { runState, subagentLabel } from "@/lib/activity-rows";
import { SUBAGENT_LABELS, subagentState } from "@/lib/subagent-state";
import { pendingLabel } from "@/lib/pending-summary";
import { contextMeter } from "@/lib/context-view";
import { HARNESS_LABELS } from "@/lib/new-session";
import { ActivityRow, GoToAgent } from "./activity";
import { CheckoutLine, WorkLine } from "./checkout-line";
import { Avatar, Dot, ago } from "./chat-shared";

const SUBAGENT_DOT = { running: "bg-live", finished: "bg-muted-foreground/40", stale: "bg-muted-foreground" };
const GROUPS = [["waiting", "Waiting on you"], ["failed", "Failed"], ["working", "Working"], ["afk", "AFK hold"]];
const METER_TONE = { full: "text-destructive", warn: "font-medium text-foreground" };
// Only what waits on the operator or works now stands on a card; the rest are divided rows.
const CARDED = ["waiting", "working"];
const short = address => address?.includes("#") ? address.slice(0, address.indexOf("#") + 9) : address;


export function StateChip({ state }) {
  return <span data-chip={state} className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium", STATE_CHIP[state])}>
    {state === "working" && <LoaderCircle className="size-3 animate-spin text-live"/>}{STATE_LABELS[state]}
  </span>;
}

function Action({ action }) {
  if (!action) return null;
  return <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
    {action.subagent && <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-xs">{action.subagent}</Badge>}
    <span className="shrink-0 font-medium text-foreground">{action.tool}</span>
    <span className="min-w-0 flex-1 truncate font-mono">{action.summary}</span>
  </p>;
}

/** A session's actions menu; Dispose waits until the session is offline and registered. */
export function SessionMenu({ node, disabled, dispose, raw, map, detailsAction, focusAfter, mark, label = "Actions for " + node.id }) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button data-tap variant="ghost" size="icon" className={cn("relative shrink-0", detailsAction ? "size-11" : "size-8")} aria-label={label}><MoreHorizontal className="size-4"/>
      {mark && <span aria-hidden data-away-mark className="md:@min-[16rem]:hidden absolute right-2 top-2.5 size-1.5 rounded-full bg-muted-foreground"/>}</Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-md:min-w-56 max-md:[&_[data-slot=dropdown-menu-item]]:min-h-11" onCloseAutoFocus={event => {
      // The closing menu holds focus, so a form its item opened gets it here.
      const next = focusAfter?.();
      if (next) { event.preventDefault(); next.focus(); }
    }}>
      {detailsAction}
      {/* The address stays reachable from the menu once a thread or task title names the row (docs/phone-ui.md). */}
      {node.id && <DropdownMenuItem disabled className="font-mono text-xs" title="Session address">{node.id}</DropdownMenuItem>}
      {raw && <DropdownMenuItem onSelect={() => raw(node)}>Raw activity</DropdownMenuItem>}
      {map && <DropdownMenuItem onSelect={() => map(node)}>History</DropdownMenuItem>}
      {dispose && <DropdownMenuItem disabled={disabled || node.online || !node.registered} onSelect={() => dispose(node)}>Dispose</DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

// One session: identity, state, last action, running subagents, pending cards or their compact count, and nested child sessions.
function SessionCard({ node, now, open, openAddress, openInbox, dispose, raw, disabled, showProject, compact }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const name = node.threadTitle || (!node.generatedName && node.name) || short(node.id);
  const folder = node.folder && node.folder !== node.project ? node.folder : "";
  const stamp = Math.max(node.seenAt || 0, node.lastActivityAt || 0);
  const activity = isOpenGroup(node.state) && stamp ? ago(stamp, now) : "";
  const running = node.subagents.filter(run => runState(run, now) === "running");
  const label = running.length ? running.length + " subagent" + (running.length === 1 ? "" : "s") : "";
  const meter = contextMeter(node.context || {});
  return <li data-session={node.id} className="flex min-w-0 flex-col gap-2">
    <div className={cn("flex min-w-0 flex-col gap-1.5 text-sm", CARDED.includes(node.state) ? "rounded-xl bg-card px-3 py-3 shadow-surface" : "border-b pb-3 pt-1", node.state === "waiting" && "ring-2 ring-primary")}>
      {compact ? <div className="flex min-w-0 items-center gap-1">
        <button type="button" onClick={() => open(node)} aria-label={"Open " + name + (node.model ? " · " + node.model : "")}
          className="flex min-h-11 min-w-0 flex-1 items-start gap-3 rounded-md text-left hover:bg-accent">
          <Avatar address={node.id} className="mt-0.5 size-8 text-xs"/>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex w-full min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-base font-semibold" title={name}>{name}</span>
            <StateChip state={node.state}/>
          </span>
          <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="min-w-0 truncate" title={[node.project, folder, node.team && node.team + " · " + node.role].filter(Boolean).join(" · ")}>{node.project}{folder && " · " + folder}{node.team && " · " + node.team + " · " + node.role}</span>
            {stillWorking(node, now) && <span className="shrink-0">· still working</span>}
            {activity && <span className="shrink-0">· {activity}</span>}
            {meter.text && <span data-context={meter.level} title="Context used" className={cn("shrink-0", METER_TONE[meter.level])}>· context {meter.text}</span>}
          </span>
          {node.model && <span data-session-model className="w-full truncate text-xs text-muted-foreground" title={node.id + " · " + node.model}>{name !== short(node.id) && <span className="font-mono">{short(node.id)} · </span>}{node.model}</span>}
          <CheckoutLine checkout={node.checkout}/>
          <WorkLine work={node.work}/>
          </span>
        </button>
        <SessionMenu node={node} disabled={disabled} dispose={dispose} raw={raw} detailsAction={
          <DropdownMenuItem onSelect={() => setDetailsOpen(value => !value)}>{detailsOpen ? "Hide session details" : "Show session details"}</DropdownMenuItem>
        }/>
      </div> : <div className="flex min-w-0 items-start gap-1">
      <button type="button" onClick={() => open(node)} aria-label={"Open " + node.id + (node.name ? " · " + node.name : "") + (node.model ? " · " + node.model : "")}
        className="flex min-w-0 flex-1 items-start gap-2.5 text-left">
        <span className="relative shrink-0">
          <Avatar address={node.id} className="size-8 text-xs"/>
          <span className="absolute -right-0.5 -bottom-0.5 flex rounded-full ring-2 ring-card"><Dot state={node.state} silent/></span>
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-start gap-2">
            <span className="line-clamp-2 min-w-0 flex-1 break-words text-base font-semibold" title={node.threadTitle || node.name || node.id}>{node.threadTitle || node.name || short(node.id)}</span>
            <StateChip state={node.state}/>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="font-mono">{short(node.id)}</span>
            {node.model && <span data-session-model title="Model" className="min-w-0 break-all">· {node.model}</span>}
            {node.owner && <span title="Agent owner">· @{node.owner}</span>}
            {node.harness && <span title="Agent type">· {HARNESS_LABELS[node.harness] || node.harness}</span>}
            {node.team && <span title="Team and role">· {node.team} · {node.role}</span>}
            {node.where && <span title="Where it runs">· {node.where}</span>}
            {showProject && <span>· {node.project}</span>}
            {stillWorking(node, now) && <span>· still working</span>}
            {activity && <span>· active {activity}</span>}
            {meter.text && <span data-context={meter.level} title="Context used"
              className={cn(METER_TONE[meter.level])}>· context {meter.text}</span>}
            {label && <Badge variant="secondary" className="h-4 px-1.5 text-xs" title="Running subagents">{label}</Badge>}
          </span>
          <CheckoutLine checkout={node.checkout}/>
          <WorkLine work={node.work}/>
        </span>
      </button>
      <GoToAgent onClick={() => open(node)}/>
      {dispose && <SessionMenu node={node} disabled={disabled} dispose={dispose} raw={raw}/>}
      </div>}
      {compact && detailsOpen && <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span className="break-all font-mono">{node.id}{node.model && " · " + node.model}</span>
        {node.owner && <span title="Agent owner">@{node.owner}</span>}
        {node.harness && <span title="Agent type">{HARNESS_LABELS[node.harness] || node.harness}</span>}
        {node.team && <span title="Team and role">{node.team} · {node.role}</span>}
        {node.where && <span title="Where it runs">{node.where}</span>}
      </div>}
      {(!compact || detailsOpen) && node.parent && <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">started by {short(node.parent)}</span>
        <GoToAgent label={"Go to parent " + node.parent} onClick={() => openAddress(node.parent, node.project)} className="size-6"/>
      </p>}
      {node.state === "failed" && <p data-offline-reason className="text-xs text-muted-foreground wrap-anywhere">{node.offlineReason}</p>}
      {node.state === "failed" && node.pending.length > 0 && <p data-stopped className="text-xs text-foreground">The agent has stopped, so an answer may not wake it.</p>}
      <Action action={node.lastAction}/>
      {running.length > 0 && <ul aria-label="Running subagents" className="ml-2 flex flex-col gap-1 border-l pl-3">
        {running.map(run => <li key={run.id} className="flex min-w-0 flex-col text-xs">
          <span className="flex min-w-0 items-center gap-1">
            <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left max-md:min-h-11" onClick={() => open(node, run.run)}>
              <LoaderCircle className="size-3 shrink-0 animate-spin text-live"/>
              <span className="min-w-0 truncate">{run.kind || "agent"} · {run.steps} {run.steps === 1 ? "step" : "steps"}{run.description && " · " + run.description}</span>
            </button>
            <GoToAgent label={"Go to subagent " + (run.kind || "agent")} onClick={() => open(node, run.run)} className="size-6 max-md:size-11"/>
          </span>
          {run.last && <span className="min-w-0 truncate pl-4 font-mono text-muted-foreground">{run.last.tool} {run.last.summary}</span>}
        </li>)}
      </ul>}
      {node.pending.length > 0 && <button type="button" data-pending-count={node.pending.length} onClick={() => openInbox ? openInbox() : open(node)}
        aria-label={pendingLabel(node.pending) + ", answer in Decisions"}
        className={cn("flex h-7 w-fit max-w-full items-center max-md:min-h-11 gap-1.5 rounded-md border px-2.5 text-xs font-medium", STATE_CHIP.waiting)}>
        <CircleHelp className="size-3.5 shrink-0"/><span className="min-w-0 truncate">{pendingLabel(node.pending)}</span>
      </button>}
    </div>
    {node.children.length > 0 && <ul aria-label={"Started by " + short(node.id)} className="ml-4 flex flex-col gap-2 border-l pl-3">
      {node.children.map(child => <SessionCard key={child.project + child.id} node={child} now={now} open={open} openAddress={openAddress} openInbox={openInbox} dispose={dispose} raw={raw} disabled={disabled} showProject={showProject} compact={compact}/>)}
    </ul>}
  </li>;
}

export function InactiveSessions({ count, failed = 0, open, onToggle, children }) {
  return <section data-group="offline" aria-label="Inactive sessions">
    <button type="button" aria-expanded={open} onClick={() => onToggle(!open)}
      className="flex min-h-11 w-full items-center gap-1.5 text-left text-sm font-medium text-muted-foreground">
      <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")}/>
      {open ? "Hide" : "Show"} {count} inactive{failed > 0 && " · " + failed + " failed"}
    </button>
    {open && children}
  </section>;
}

/** The address of each card and of the cards nested under it. */
const addresses = nodes => nodes.flatMap(node => [node.id, ...addresses(node.children)]);

/** Session cards grouped Waiting on you, Failed in the last day, Working, and AFK hold, then children. Older failures and Idle join Offline in the collapsed inactive section; Offline splits a Dead section (silent a day) behind one tap. */
export function SessionList({ sessions, now, open, openAddress, openInbox, dispose, raw, disabled, showProject, compact, empty, inactiveOpen, onInactiveToggle, deadOpen, onDeadToggle, waiting = [], pending, children, waitingRow = false }) {
  const tree = sessionTree(sessions || [], now, { separateOffline: true });
  if (!tree.length && !waiting.length) return <><p role={pending ? "status" : undefined} className="py-16 text-center text-sm text-muted-foreground">{pending ? "Loading more sessions…" : empty}</p>{children}</>;
  const card = node => <SessionCard key={node.project + node.id} node={node} now={now} open={open} openAddress={openAddress} openInbox={openInbox} dispose={dispose} raw={raw} disabled={disabled} showProject={showProject} compact={compact}/>;
  const { open: openGroups, idle, failed } = listedGroups(tree, now);
  const [offline, dead] = deadSplit(tree, now);
  const countNodes = nodes => nodes.reduce((total, node) => total + 1 + countNodes(node.children), 0);
  const failedCount = countNodes(failed);
  const inactiveCount = failedCount + countNodes(idle) + countNodes(offline) + countNodes(dead);
  return <div className="flex min-w-0 flex-col gap-8">
    {GROUPS.map(([group, title]) => {
      const list = openGroups.get(group) || [];
      const elsewhere = group === "waiting" ? waitingElsewhere(waiting, addresses(list)) : 0;
      if (!list.length && !elsewhere) return null;
      if (waitingRow && group === "waiting") return <section key={group} data-group={group} aria-label={title} className="relative flex min-h-16 items-center gap-2 rounded-xl bg-primary px-4 max-[359px]:px-3 text-primary-foreground">
        <h2 className="flex-1 whitespace-nowrap text-lg font-bold max-[359px]:text-base">{title} · {waiting.length || list.length}</h2>
        <button type="button" onClick={openInbox} data-waiting-elsewhere={elsewhere} className="flex items-center gap-1 text-sm font-semibold after:absolute after:inset-0 after:rounded-xl">Open Decisions<ChevronRight aria-hidden className="size-4"/></button>
      </section>;
      const body = <ul className="flex flex-col gap-2">{list.map(card)}</ul>;
      return <section key={group} data-group={group} aria-label={title}>
        <h2 className={cn("flex items-center gap-2 pb-3 text-lg font-bold", group === "waiting" && "text-primary")}><span aria-hidden className={cn("size-2 rounded-full", STATE_DOT[group])}/>{title} · {group === "waiting" ? waiting.length || list.length : list.length}</h2>{list.length > 0 && body}
        {elsewhere > 0 && <button type="button" onClick={openInbox} data-waiting-elsewhere={elsewhere}
          className="flex min-h-9 items-center text-xs font-medium text-primary underline-offset-2 hover:underline max-md:min-h-11">{elsewhereLabel(elsewhere, list.length)}</button>}
      </section>;
    })}
    {children}
    {inactiveCount > 0 && <InactiveSessions count={inactiveCount} failed={failedCount} open={inactiveOpen} onToggle={onInactiveToggle}>
      {failed.length > 0 && <ul className="flex flex-col gap-2 pb-2">{failed.map(card)}</ul>}
      {idle.length > 0 && <ul className="flex flex-col gap-2">{idle.map(card)}</ul>}
      {offline.length > 0 && <ul className="flex flex-col gap-2">{offline.map(card)}</ul>}
      {dead.length > 0 && <section data-group="dead" aria-label="Dead sessions">
        <button type="button" aria-expanded={Boolean(deadOpen)} onClick={() => onDeadToggle?.(!deadOpen)}
          className="flex w-full items-center gap-1.5 pb-2 text-left text-xs font-medium text-muted-foreground">
          <ChevronRight className={cn("size-3.5 transition-transform", deadOpen && "rotate-90")}/>Dead · {dead.length}
          <span className="normal-case tracking-normal">· offline for over a day</span>
        </button>
        {deadOpen && <ul className="flex flex-col gap-2">{dead.map(card)}</ul>}
      </section>}
    </InactiveSessions>}
    {pending && <p role="status" className="text-center text-sm text-muted-foreground">Loading more sessions…</p>}
  </div>;
}

/** A session's subagent runs; picking one shows only that run's rows. */
export function SubagentList({ rows, session, run, pick, when, now, back, childRuns = [], agents = [], openChild }) {
  const runs = rows.filter(row => row.type === "subagent" && row.agent === session);
  const chosen = run && runs.find(row => row.run === run);
  if (chosen) return <div className="flex min-w-0 flex-col gap-3" data-run={chosen.run}>
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" className="h-8 rounded-md" onClick={back}><CornerLeftUp/>Back to parent</Button>
      <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => pick("")}>All subagents</button>
    </div>
    <p className="text-sm font-medium">{subagentLabel(chosen, now)}{chosen.description && " · " + chosen.description}</p>
    {chosen.rows.map(item => <ActivityRow key={item.id} row={item} when={when}/>)}
  </div>;
  if (!runs.length && !childRuns.length) return <div className="flex flex-col items-center gap-2 py-16 text-center">
    <p className="text-sm text-muted-foreground">{run ? "That subagent run is not in the recent activity." : "This session has not started any subagents."}</p>
    {!run && <p className="max-w-64 text-xs text-muted-foreground">Its own steps are in the chat. This tab lists the runs it delegated to.</p>}
  </div>;
  const childState = child => {
    const agent = agents.find(item => item.id === child.id);
    return STATE_LABELS[agent ? sessionState(agent, now) : "offline"];
  };
  const children = <ul aria-label="Child sessions" className="flex min-w-0 flex-col gap-2">
    {childRuns.map(child => <li key={child.id}>
      <button type="button" onClick={() => openChild(child)} className="flex w-full min-w-0 items-start gap-2.5 border-b py-2.5 text-left text-sm hover:bg-accent">
        <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 font-medium">{child.kind} · {short(child.id)} · {childState(child)}</span>
          {child.description && <span className="min-w-0 truncate text-xs text-muted-foreground">{child.description}</span>}
        </span>
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
      </button>
    </li>)}
  </ul>;
  if (!runs.length) return children;
  return <div className="flex min-w-0 flex-col gap-4">
  {childRuns.length > 0 && children}
  <ul aria-label="Subagents" className="flex min-w-0 flex-col gap-2">
    {[...runs].reverse().map(row => <li key={row.id}>
      <button type="button" onClick={() => pick(row.run)} className="flex w-full min-w-0 items-start gap-2.5 border-b py-2.5 text-left text-sm hover:bg-accent">
        {runState(row, now) === "running" ? <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-live"/> : <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", SUBAGENT_DOT[subagentState(row, now)])}/>
            <span className="shrink-0">{SUBAGENT_LABELS[subagentState(row, now)]}</span>
          </span>
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{subagentLabel(row, now)}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{row.description ? row.description + " · " : ""}started {when(row.time * 1000)}</span>
          {row.last && <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{row.last.tool} {row.last.summary}</span>}
        </span>
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
      </button>
    </li>)}
  </ul>
  </div>;
}
