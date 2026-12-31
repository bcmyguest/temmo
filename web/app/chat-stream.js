// The console's live stream: one /api/events subscription per view, and the view cache
// that lets a screen switch render from the last frame while the new stream revalidates it.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connection } from "@/lib/connection";
import { createLink, runStream } from "@/lib/stream-link";
import { subscribeUiEvents } from "@/lib/ui-events";
import { streamViews } from "@/lib/stream-views";
import { AUTH_CHECK, checkBuild, initial } from "./chat-api";

const STALE_AFTER_MS = 20_000;

/** The shared connection's light, since when it is down, and the server's reason when a retry cannot help. */
export const useConnection = () => useSyncExternalStore(connection.subscribe, connection.snapshot, connection.snapshot);

/**
 * Owns the streamed screen for one `requested` stream key.
 * `route` is the console's live route ref: frames for a stream the console has left are dropped.
 * `onReady` runs on the first state frame (the console refreshes its clock there).
 */
export function useStream({ requested, route, account, onReady }) {
  const [cached] = useState(() => streamViews.restore(requested));
  const [data, setData] = useState(cached?.data || initial);
  const [activity, setActivity] = useState(cached?.activity || []);
  // A2UI surfaces by id, from the stream's ACTIVITY_SNAPSHOT frames.
  const [surfaces, setSurfaces] = useState(cached?.surfaces || {});
  // A restored view is already complete, so its screen renders at once instead of waiting for the new state frame.
  const [ready, setReady] = useState(Boolean(cached));
  // An error of the page itself; the connection has its own light (web/lib/connection.ts).
  const [problem, setProblem] = useState("");
  const [revision, setRevision] = useState(0);
  const linkRef = useRef(null);
  const link = linkRef.current ??= createLink();
  useEffect(() => () => connection.reset(), []);

  // A switch to a screen already in the cache shows its last frame at once; the new stream revalidates it.
  function restore(nextStream) {
    const view = streamViews.restore(nextStream);
    if (view) { setData(view.data); setActivity(view.activity); setSurfaces(view.surfaces); }
    else setActivity([]);
    setReady(Boolean(view));
    setProblem("");
    return view;
  }

  // Pull to refresh and Retry: reconnect now; a failure turns the light red at once.
  function retry() {
    link.retrying = true;
    setRevision(n => n + 1);
  }

  useEffect(() => {
    const current = () => requested === route.current;
    const reconnect = () => { link.quietRetry = true; setRevision(n => n + 1); };
    // Every frame of this stream also builds the cached view, so a switch back shows the newest one.
    const view = streamViews.connect(requested);
    const stream = runStream({
      key: requested, link, connection, subscribe: subscribeUiEvents, current,
      request: signal => fetch("/api/events?frames=agui&rows=1&" + requested, { headers: { Accept: "text/event-stream" }, signal }),
      again: () => setRevision(n => n + 1),
      onProblem: setProblem,
      onRefused: () => { if (account.enabled) window.dispatchEvent(new Event(AUTH_CHECK)); },
      onEvent({ event, data }, first) {
        const next = view(event, data);
        if (!next) return;
        if (event === "state") {
          if (first) checkBuild();
          setReady(true); setProblem(""); onReady();
        }
        // The cached view is the one source for all three, so a reconnect keeps a surface that did not change.
        setData(next.data); setActivity(next.activity); setSurfaces(next.surfaces);
      },
    });
    // Phones suspend background pages and can leave a dead stream open; reconnect quietly on return.
    const resume = () => {
      if (document.visibilityState === "hidden") { link.hiddenAt = Date.now(); connection.pause(); return; }
      const away = link.hiddenAt && Date.now() - link.hiddenAt > STALE_AFTER_MS;
      connection.resume();
      if (stream.closed() || away) reconnect();
      else link.hiddenAt = 0;
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", reconnect);
    return () => {
      stream.stop();
      link.hiddenAt = 0;
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", reconnect);
    };
  }, [requested, revision]);

  return { cached, data, activity, surfaces, ready, problem, freshAt: link.freshAt.get(requested) || 0, restore, retry };
}
