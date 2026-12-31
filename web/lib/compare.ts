// What the server and the page share about a comparison (docs/threads.md "Compare attempts"); no imports, so the page can load it.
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

export type AttemptPhase = "waiting" | "starting" | "queued" | "working" | "needs-you" | "finished" | "failed" | "refused";
export type AttemptView = AttemptRow & {
  phase: AttemptPhase;
  /** Where the session's own record says it runs; null until there is a session. */
  place: "sandbox" | "host" | null; sandbox?: string;
  at?: number;
};

/** What GET /api/compare answers for a thread; `stopped` once no attempt can still change its work by itself. */
export type ComparisonView = Omit<Comparison, "attempts" | "v"> & { attempts: AttemptView[]; stopped: boolean };
