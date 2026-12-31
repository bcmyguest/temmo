// What the server and the page share about a comparison (docs/threads.md "Compare attempts"); types only from elsewhere, so the page can load it.
import type { DiffEntry } from "../../lib/diff-files.ts";

export const MAX_ATTEMPTS = 3;
/** The attempt number of the session that reviews a comparison. */
export const REVIEWER = 0;

/** The agent "Add another agent" offers: one not picked yet, as two different agents are the usual comparison, else the first again with its model. */
export function nextAgent(picked: { harness: string; model?: string }[], startable: string[]): { harness: string; model: string } {
  const [lead] = picked;
  const other = startable.find((id) => !picked.some((item) => item.harness === id));
  return other ? { harness: other, model: "" } : { harness: lead.harness, model: lead.model ?? "" };
}

/** Whose usage a start spends: Claude, Codex and Grok run on the operator's plan, OpenCode on whichever provider its model names, a local one included. */
export function usageNote(harnesses: string[]): string {
  if (!harnesses.includes("opencode")) return "All use your plan.";
  return harnesses.every((id) => id === "opencode") ? "All use the models you pick." : "OpenCode uses the model you pick; the others use your plan.";
}

/** A run's name where space is short; no two runs share it. */
export const shortOf = ({ name, short }: { name: string; short?: string }): string => short ?? name;

export const listNames = (names: string[]): string => names.join(" and ");
/** Names in a row; a name that holds a comma itself ("Opus 5.6, run 1") calls for semicolons. */
export const commaList = (names: string[]): string => names.join(names.some((name) => name.includes(",")) ? "; " : ", ");

export type AttemptState = "waiting" | "starting" | "queued" | "started" | "refused";
export type AttemptRow = {
  n: number; harness: string; model?: string; name: string; branch: string;
  /** The name for buttons and chips, where the full one is too long for a phone (lib/run-names.ts). */
  short?: string;
  /** The model its session said it runs, when the operator picked none or one without a version. */
  reported?: string;
  state: AttemptState; session?: string; queueId?: string;
  /** When the runner's queue was first seen without this start, while it had no session yet. */
  leftQueueAt?: number;
  /** Why the start was refused, as the runner said it. */
  reason?: string;
};
export type Comparison = {
  v: 1; thread: string; project: string; prompt: string;
  /** The full commit every attempt starts from, and what the operator picked to name it. */
  base: string; from: string;
  createdAt: number; attempts: AttemptRow[];
  review?: StoredReview; kept?: Kept;
  /** True until the first time all have stopped, while a run's model is still to be reported: its name may change then, and never after. */
  naming?: boolean;
  /** What the operator sent the attempts after the task, oldest first. */
  followUps?: FollowUp[];
};

/** One operator message and the attempts that got it, each with its copy's id on the bus; `image` says one was attached. */
export type FollowUp = { at: number; text: string; to: { n: number; id: string }[]; image?: boolean };

/** The attempt the operator kept, for good; `failed` names the others whose session could not be closed. */
export type Kept = { n: number; at: number; failed?: { n: number; reason: string }[] };

export type AttemptPhase = "waiting" | "starting" | "queued" | "working" | "needs-you" | "saving" | "finished" | "failed" | "refused";
export type AttemptView = AttemptRow & {
  phase: AttemptPhase;
  /** Where the session's own record says it runs; null until there is a session. */
  place: "sandbox" | "host" | null; sandbox?: string;
  at?: number;
  /** True while its session can still take a message. */
  open?: boolean;
  /** True while Temmo runs the project's checks on its commit; "passed" once all of them did. */
  checking?: boolean | "passed";
  /** True once a reviewer answered about the commit it has now. */
  reviewed?: boolean;
  /** Why its last edits could not be copied out of its sandbox; what is compared is older. */
  unsaved?: string;
};

/** What GET /api/compare answers for a thread; `stopped` once no attempt can still change its work by itself. */
export type ComparisonView = Omit<Comparison, "attempts" | "v" | "review" | "naming"> & {
  attempts: AttemptView[]; stopped: boolean;
  /** How many files of the kept attempt no commit holds. */
  uncommitted?: number;
};

/** A file of an attempt's change; `folded` left its lines out because there are too many for a page. */
export type WorkFile = DiffEntry & { folded?: boolean };
/** What git says an attempt changed, or `error` when it could not be read. */
export type AttemptWork = {
  n: number; commit: string; error?: string; files: WorkFile[]; added: number; removed: number;
  /** Tests its added lines declare, less those its removed lines did. */
  newTests: number; testFiles: number;
  /** Changed files that decide what the project's checks do. */
  checkFiles: string[];
};

export type CheckResult = "passed" | "failed" | "timed-out" | "could-not-run";
/** One check command as Temmo ran it: only exit code 0 is "passed". `output` is untrusted plain text, its last part when long. */
export type CheckRun = { command: string; result: CheckResult; code: number | null; reason?: string; output: string; ms: number };
/** The checks of one attempt's commit; `waiting` is a full sandbox limit, `queued` another attempt's turn. */
export type AttemptChecks = { n: number; commit: string; commands: string[]; state: "queued" | "waiting" | "running" | "done"; at: number; runs: CheckRun[]; reason?: string };
/** The project's check commands, what its package names could be offered as, and what they said about each attempt. */
export type ChecksView = { commands: string[]; suggested: string[]; attempts: AttemptChecks[] };

export const MAX_CHECKS = 10;
export const CHECK_MAX = 300;
/** Results of a list the operator changed since. */
export const olderChecks = (checks: Pick<AttemptChecks, "commands">, commands: string[]): boolean => JSON.stringify(checks.commands) !== JSON.stringify(commands);
export const checksActive = (attempts: Pick<AttemptChecks, "state">[]): boolean => attempts.some((attempt) => attempt.state !== "done");

/** A validated review: one text per attempt number for each difference, and the attempt it would keep, or null for no clear winner. All of it is untrusted plain text. */
export type ReviewResult = { rows: { label: string; cells: { n: number; text: string }[] }[]; pick: number | null; why: string; instead: string };
/** The review of a comparison: `reason` says why there is no result. */
export type ReviewView = { state: "starting" | "running" | "done"; at: number; result?: ReviewResult; reason?: string; /** True when an attempt's commit changed since. */ older?: boolean; /** True when it started by itself on the work a follow-up changed. */ again?: boolean };
/** `order` holds the attempt behind each letter, A first; `past` the sessions of earlier reviews. */
export type StoredReview = Omit<ReviewView, "older"> & { order: number[]; commits: string[]; past: string[]; session?: string; queueId?: string };
