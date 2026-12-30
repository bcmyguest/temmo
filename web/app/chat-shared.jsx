"use client";
// Small pieces every chat view shares: relative time, address helpers, the wide breakpoint hook, the sender avatar
// and its online dot.
import { useEffect, useState } from "react";
import { HarnessLogo, hasLogo } from "./logos";
import { Avatar as BaseAvatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { ago } from "@/lib/age";
import { STATE_DOT, STATE_LABELS, STATE_TEXT, isLive } from "@/lib/session-state";

export const clock = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export { ago };

export const peerOf = address => String(address || "").split("#")[0];
export const short = address => address?.includes("#") ? address.slice(0, address.indexOf("#") + 9) : address;

// The width breakpoint the side-by-side layout turns on at.
export const WIDE = "(min-width: 768px)";

/** True from md up, where the sidebar, chat and panel sit side by side. */
export function useWide() {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const sync = () => setWide(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return wide;
}

// Literal classes so Tailwind emits them; any other agent peer takes the generic agent tint.
export const HARNESS_TINT = { claude: "text-claude", codex: "text-codex", cursor: "text-cursor", opencode: "text-opencode" };

/** The harness tint class for a peer: its own, the generic agent tint for another agent, none for the operator or system. */
export function harnessTint(peer) {
  return HARNESS_TINT[peer] || (peer && peer !== "operator" && peer !== "system" ? "text-agent" : "");
}

export function Avatar({ address, className, by }) {
  const peer = peerOf(address);
  const tint = by ? "" : harnessTint(peer);
  const label = by ? by.slice(0, 2).toUpperCase() : peer === "operator" ? "You" : peer === "system" ? "Sys" : peer.slice(0, 2).toUpperCase();
  const fallback = !by && hasLogo(peer) ? <HarnessLogo peer={peer} className="size-[55%]"/> : label;
  return <BaseAvatar title={address} className={cn("size-8 shrink-0 rounded-md text-xs font-medium [&_[data-slot=avatar-fallback]]:rounded-md [&_[data-slot=avatar-fallback]]:bg-muted", !tint && "[&_[data-slot=avatar-fallback]]:text-muted-foreground", className)}><AvatarFallback data-harness={tint ? peer : undefined} className={tint}>{fallback}</AvatarFallback></BaseAvatar>;
}

/** The harness rail beside a row; a continued row joins the one above it into one turn. */
export function SpineRail({ agent, continued }) {
  return <span aria-hidden className={cn("absolute inset-y-0 left-0 w-0.5 bg-current", continued && "-top-2", harnessTint(peerOf(agent)) || "text-agent")}/>;
}

/** A session state's dot and its name for a screen reader; silent when text beside it already names the state. */
export function Dot({ state, silent = false }) {
  return <><span aria-hidden data-dot={state} className={cn("inline-block size-2 shrink-0 rounded-full", STATE_DOT[state])}/>{!silent && <span className="sr-only">{STATE_LABELS[state]}</span>}</>;
}

/** A session's state by name, for a row with no room for a chip. */
export function StateText({ state }) {
  return <span data-state={state} className={cn("shrink-0 text-xs", STATE_TEXT[state])}>{STATE_LABELS[state]}</span>;
}

/** Team and role for a session address, from the agent list. Empty when the session holds no live role. */
export function seatOf(agents, address) {
  const agent = (agents || []).find(item => item.id === address);
  return agent?.team ? agent.team + " · " + agent.role : "";
}

/** "msg 3m ago · active just now" only while the session is waiting, held, or working. Hook seenAt is not a turn. */
export function seen(item, now) {
  const live = item.live === true || (item.live === undefined && isLive(item, now));
  return live && item.activeAt ? `msg ${ago(item.lastMessageAt, now)} · active ${ago(item.activeAt, now)}` : `msg ${ago(item.lastMessageAt, now)}`;
}

// The session's human name after its address, when the harness or its first prompt gives one.
export function SessionName({ agent }) {
  return agent?.name ? <span className="block min-w-0 truncate text-xs text-muted-foreground" title={agent.name}>{agent.name}</span> : null;
}
