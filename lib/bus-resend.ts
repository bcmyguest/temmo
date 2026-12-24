/**
 * Sends a bus request again when its connection was lost (docs/configuration.md "Bus store"). A refused connection
 * carried nothing, so it is always safe to repeat. After a closed or reset one the bus may have taken the request, so
 * only a request the bus recognises a second time is repeated: a read, or a publish with a key on a bus that keeps keys.
 */
import { scheduler } from "node:timers/promises";

/** The response header of a bus that stores one event per publish key; ntfy and older buses lack it. */
export const PUBLISH_KEY_HEADER = "x-temmo-publish-key";
/** How long the UI server keeps sending: a bus restart takes about 1 s. */
export const RESEND_MS = 8000;
/**
 * How long the bus keeps an idle connection. Node's 5 s closes ones clients still reuse: when the bus's loop stalls, it
 * then closes a connection whose next request it has not read (reproduced with a 7 s stall, 2026-12-24).
 */
export const KEEP_ALIVE_MS = 65_000;
const PUBLISH_KEY = /^[a-f0-9-]{36}$/;
const FIRST_WAIT_MS = 100;
const MAX_WAIT_MS = 1000;
const LOST = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);

/** The key a publish carries, or undefined when it has none the bus accepts. */
export const publishKey = (key: unknown) => (typeof key === "string" && PUBLISH_KEY.test(key) ? key : undefined);

/** The id of the event the bus answers a publish with, or "". */
export function publishedId(text: string): string {
  try {
    const id = JSON.parse(text)?.id;
    return typeof id === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(id) ? id : "";
  } catch {
    return "";
  }
}

const keyed = new Set<string>();

/** Notes from any answer whether the bus at url keeps publish keys. */
export function noteBus(url: string, res: Response): void {
  if (res.headers.has(PUBLISH_KEY_HEADER)) keyed.add(url);
  else keyed.delete(url);
}

export const keepsKeys = (url: string): boolean => keyed.has(url);

function lostHow(error: unknown): "refused" | "lost" | null {
  const cause = (error as { cause?: { code?: string } } | null)?.cause;
  if (cause?.code === "ECONNREFUSED") return "refused";
  return LOST.has(cause?.code ?? "") ? "lost" : null;
}

/** Runs send until it answers, fails for another reason, or forMs has passed; repeatable says whether a lost request may go again. */
export async function resend<T>(send: () => Promise<T>, { forMs = 0, repeatable, signal }: { forMs?: number; repeatable: () => boolean; signal?: AbortSignal }): Promise<T> {
  const until = Date.now() + forMs;
  for (let wait = FIRST_WAIT_MS; ; wait = Math.min(wait * 2, MAX_WAIT_MS)) {
    try {
      return await send();
    } catch (error) {
      const how = lostHow(error);
      if (!how || (how === "lost" && !repeatable()) || Date.now() + wait > until) throw error;
      await scheduler.wait(wait, { signal });
    }
  }
}
