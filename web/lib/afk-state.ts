// What the AFK control says and offers. The server resolves the mode (lib/mode-record.ts); this only words it.

export type AwayChoice = { mode: string; scope?: string; idle: number };
export type Afk = { why: "manual" | "no-signal" | "present" | "idle"; away: AwayChoice; promptAt?: number };
export type AfkChange = { mode: string; scope?: string } | { clear: true } | { away: AwayChoice };

export const SOURCES = [
  ["automatic", "Automatic", "Present while you type prompts at a terminal"],
  ["present", "Hold present", "Questions stay in the terminal until you change this"],
  ["away", "Hold away", "Questions come to the phone until you change this"],
];
export const AWAY_CHOICES = [
  ["on", "Post and wait", "Progress notes and questions come to the phone"],
  ["quiet", "Quiet", "Blocking questions only, no progress notes"],
  ["auto", "Decide routine steps", "Agents answer their own questions within a scope"],
];
export const IDLE_CHOICES = [5, 10, 20, 30, 60];
const DEFAULT_AWAY: AwayChoice = { mode: "on", idle: 10 };

/** "Present", "Away", "Away, quiet" or "Away, auto risky"; "AFK off" when nothing says where the operator is, "AFK…" until the mode is known. */
export function afkLabel(mode: string | undefined, scope?: string, afk?: Afk): string {
  if (!mode) return "AFK…";
  if (mode === "off") return !afk || afk.why === "no-signal" ? "AFK off" : "Present";
  if (mode === "on") return "Away";
  return "Away, " + (mode === "auto" ? "auto " + (scope ?? "risky") : mode);
}

function ago(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return minutes + " min ago";
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? hours + " h ago" : Math.floor(hours / 24) + " days ago";
}

/** Why the mode is what it is, in one line. */
export function afkReason(afk: Afk | undefined, now: number): string {
  switch (afk?.why) {
    case "manual": return "Held by you until you change it";
    case "present": return "Prompt typed at a terminal " + ago(now - (afk.promptAt ?? now));
    case "idle": return "Last terminal prompt " + ago(now - (afk.promptAt ?? now));
    default: return "No terminal prompt seen yet, so the last mode you set stands";
  }
}

export function afkSource(mode: string, afk?: Afk): string {
  if (afk?.why !== "manual") return "automatic";
  return mode === "off" ? "present" : "away";
}

/** What agents do while away: the held mode when the operator holds away, else the saved away setting. */
export function awayChoice(mode: string, scope: string | undefined, afk?: Afk): AwayChoice {
  const saved = afk?.away ?? DEFAULT_AWAY;
  return afkSource(mode, afk) === "away" ? { mode, ...(scope ? { scope } : {}), idle: saved.idle } : saved;
}

/** The state's mode, scope and afk once the operator's change is stored; the server's own rule is explainMode (lib/mode-record.ts). */
export function afkAfter({ mode, scope, afk }: { mode: string; scope?: string; afk?: Afk }, change: AfkChange, now: number) {
  if ("mode" in change) return { mode: change.mode, afkScope: change.scope, afk: afk && { ...afk, why: "manual" } };
  const away = "away" in change ? change.away : afk?.away ?? DEFAULT_AWAY;
  const promptAt = afk?.promptAt;
  if ("away" in change && afk?.why === "manual" || !promptAt) return { mode, afkScope: scope, afk: { ...afk, away, why: "away" in change ? afk?.why : "no-signal" } };
  if (now < promptAt + away.idle * 60_000) return { mode: "off", afkScope: undefined, afk: { ...afk, away, why: "present" } };
  return { mode: away.mode, afkScope: away.scope, afk: { ...afk, away, why: "idle" } };
}
