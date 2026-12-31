/** What a session's registry record keeps when a hook writes it again. */
import { statedPurpose } from "../thread-purpose.ts";

export type Carried = { claudePermission?: string; parentNotifiedAt?: number; subagentHintAt?: number; purpose?: string };

/** The /permission value for a later wake, the notices already given, and what the session is for: a new purpose, else the kept one. */
export function carriedFields(own: Carried, purpose?: string): Carried {
  const kept = statedPurpose(purpose) || statedPurpose(own.purpose);
  return {
    ...(typeof own.claudePermission === "string" ? { claudePermission: own.claudePermission } : {}),
    ...(Number.isSafeInteger(own.parentNotifiedAt) ? { parentNotifiedAt: own.parentNotifiedAt } : {}),
    ...(Number.isSafeInteger(own.subagentHintAt) ? { subagentHintAt: own.subagentHintAt } : {}),
    ...(kept ? { purpose: kept } : {}),
  };
}
