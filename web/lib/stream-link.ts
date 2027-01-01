// One view's live stream and its reconnect ladder. What the connection does goes to the light; what the page did wrong goes to onProblem.
import type { createConnection } from "./connection.ts";

const FIRST_RETRY_MS = 500;
const RETRY_MS = 3_000;

type StreamError = { status?: number; payload?: { error?: string } } | undefined;
type Update = { event: string; data: unknown };
type Observer = { next: (update: Update) => void; error: (error?: StreamError) => void; complete: () => void };

/** What outlives one stream: a manual retry under way, the one quiet retry after a refusal, and when each view was last current. */
export type Link = { retrying: boolean; quietRetry: boolean; hiddenAt: number; freshAt: Map<string, number> };
export const createLink = (): Link => ({ retrying: false, quietRetry: true, hiddenAt: 0, freshAt: new Map() });

type Options = {
  key: string;
  link: Link;
  connection: ReturnType<typeof createConnection>;
  /** Asks for the stream; its answer proves the server is reachable. */
  request: (signal: AbortSignal) => Promise<Response>;
  subscribe: (request: () => Promise<Response>, observer: Observer) => { unsubscribe: () => void };
  current: () => boolean;
  /** first marks the first state of each connection. */
  onEvent: (update: Update, first: boolean) => void;
  /** An error of the page itself, such as an unknown project or a signed-out account. */
  onProblem: (text: string) => void;
  onRefused: () => void;
  again: () => void;
};

/** Opens the stream and keeps it open until stop(). closed() says the server refused it, so nothing retries by itself. */
export function runStream({ key, link, connection, request, subscribe, current, onEvent, onProblem, onRefused, again }: Options) {
  let controller: AbortController;
  let subscription: { unsubscribe: () => void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let live = false;
  let wait = FIRST_RETRY_MS;

  function dropped() {
    if (live) link.freshAt.set(key, link.hiddenAt || Date.now());
    live = false;
  }
  function problem(text: string) {
    closed = true;
    link.retrying = false;
    connection.up();
    onProblem(text);
  }
  // A refusal in Temmo's own words, such as an unknown project, is the page's; any other answer means something else stands in the way.
  function refused(status: number, reason = "") {
    closed = true;
    onRefused();
    if (link.quietRetry && !link.retrying) { link.quietRetry = false; timer = setTimeout(again, FIRST_RETRY_MS); return; }
    if (reason) return problem(reason);
    link.retrying = false;
    connection.failed("HTTP " + status);
  }
  function disconnected(error?: StreamError) {
    if (controller.signal.aborted || !current()) return;
    controller.abort();
    dropped();
    // A 5xx comes from a proxy whose server is away, for example during a deploy, so it heals like a lost connection.
    if (error?.status && error.status < 500) return refused(error.status, error.payload?.error);
    if (link.retrying) { link.retrying = false; connection.failed(); }
    else connection.lost();
    timer = setTimeout(open, wait);
    wait = RETRY_MS;
  }
  function open() {
    const { signal } = controller = new AbortController();
    connection.asked();
    subscription = subscribe(() => request(signal).then(response => {
      if (response.ok && !signal.aborted) connection.reached();
      return response;
    }), {
      next(update) {
        if (signal.aborted || !current()) return;
        if (update.event === "problem") {
          controller.abort();
          subscription?.unsubscribe();
          dropped();
          return problem((update.data as { error: string }).error);
        }
        const first = update.event === "state" && !live;
        if (update.event === "state") {
          live = true;
          wait = FIRST_RETRY_MS;
          link.retrying = false; link.quietRetry = true;
          connection.up();
        }
        onEvent(update, first);
      },
      error: disconnected,
      complete: disconnected,
    });
  }
  open();
  return {
    closed: () => closed,
    stop() { dropped(); clearTimeout(timer); controller.abort(); subscription?.unsubscribe(); },
  };
}
