// What the server and the page share about a comparison (docs/threads.md "Compare attempts"); types only from elsewhere, so the page can load it.
import type { DiffEntry } from "../../lib/diff-files.ts";

export const MAX_ATTEMPTS = 3;

export type AttemptState = "waiting" | "starting" | "queued" | "started" | "refused";
export type AttemptRow = {
  n: number; harness: string; model?: string; name: string; branch: string;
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
};

export type AttemptPhase = "waiting" | "starting" | "queued" | "working" | "needs-you" | "saving" | "finished" | "failed" | "refused";
export type AttemptView = AttemptRow & {
  phase: AttemptPhase;
  /** Where the session's own record says it runs; null until there is a session. */
  place: "sandbox" | "host" | null; sandbox?: string;
  at?: number;
  /** True while its session can still take a message. */
  open?: boolean;
  /** Why its last edits could not be copied out of its sandbox; what is compared is older. */
  unsaved?: string;
};

/** What GET /api/compare answers for a thread; `stopped` once no attempt can still change its work by itself. */
export type ComparisonView = Omit<Comparison, "attempts" | "v"> & { attempts: AttemptView[]; stopped: boolean };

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
