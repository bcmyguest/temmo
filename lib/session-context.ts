// A session's context as the UI shows it: the recorded tokens against the limit that applies.
import { claudeCompactWindow } from "./claude-settings.ts";
import type { Cfg } from "./messaging.ts";
import { contextWindow } from "./model-windows.ts";
import { readOwn, readOwned } from "./sessions/registry.ts";
import { readContext, type ContextRead } from "./usage.ts";

/** window is the limit that applies; modelWindow is the model's own maximum, present only when a smaller compaction limit applies. */
export type SessionContext = Omit<ContextRead, "claude"> & { modelWindow?: number };

/** The session's recorded context, its window from the harness or else from the model's row in lib/model-windows.ts, lowered to Claude's auto-compact window. */
export function sessionContext(cfg: Cfg, { peer, session, harness, model }: { peer: string; session: string; harness: string; model?: string }, env: NodeJS.ProcessEnv = process.env): SessionContext {
  const own = { ...cfg, peer, session };
  const { claude, ...context } = readContext(own);
  const window = contextWindow(context, harness, model);
  if (harness !== "claude" || window === null || context.tokens === null || !model) return { ...context, window };
  const seen = readOwn(own), held = readOwned(own, session);
  const folder = seen.cwd ?? held?.cwd;
  const sandbox = seen.sandbox === true || held?.place === "openshell";
  const limit = claudeCompactWindow({ folder: typeof folder === "string" ? folder : "", model, sandbox, launch: claude, env });
  return limit !== null && limit < window ? { ...context, window: limit, modelWindow: window } : { ...context, window };
}

/** A Home card's context meter, only when a token count is recorded. */
export function cardContext(...args: Parameters<typeof sessionContext>) {
  const { tokens, window, modelWindow } = sessionContext(...args);
  return tokens === null ? {} : { context: { tokens, window, ...(modelWindow ? { modelWindow } : {}) } };
}
