// A chat draws its newest messages first and adds the older ones above them a few at a time, so a long chat opens at once.
import { createContext, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { StickToBottomContext } from "use-stick-to-bottom";

// More than a screen of the shortest rows; a slow phone draws a step in about a tenth of a second.
const STEP = 20;
// A busy page still adds the next step after this long.
const STEP_MS = 200;

/** Runs a jump to a message now, or once the older messages hold it. The jump answers whether it found its message. */
export const JumpContext = createContext<(jump: () => boolean) => void>(jump => void jump());

function whenIdle(run: () => void) {
  if (typeof requestIdleCallback !== "function") { const timer = setTimeout(run); return () => clearTimeout(timer); }
  const idle = requestIdleCallback(run, { timeout: STEP_MS });
  return () => cancelIdleCallback(idle);
}

/** The entries to draw now, the newest ones first; whole draws every one from the start. */
export function useOlderMessages<T>(entries: T[], stick: RefObject<StickToBottomContext | null>, whole: boolean) {
  const [count, setCount] = useState(whole || entries.length <= STEP ? Infinity : STEP);
  const more = count < entries.length;
  const adding = useRef(more), waiting = useRef<(() => boolean) | null>(null);
  adding.current = more;
  useEffect(() => more ? whenIdle(() => setCount(current => current + STEP)) : setCount(Infinity), [more, count]);
  useEffect(() => {
    const list = stick.current?.scrollRef.current, content = stick.current?.contentRef.current;
    if (!adding.current || !list || !content) return;
    let first = content.firstElementChild as HTMLElement | null, top = first?.offsetTop ?? 0;
    // The browser's own anchoring would move the list a second time.
    list.style.setProperty("overflow-anchor", "none");
    const stop = () => { observer.disconnect(); list.style.removeProperty("overflow-anchor"); };
    // Runs before the taller list is painted: it scrolls by what came in above, so the reader keeps their place.
    const observer = new ResizeObserver(() => {
      const above = first?.isConnected ? first.offsetTop - top : 0;
      if (above) list.scrollBy({ top: above, behavior: "instant" });
      const added = first !== content.firstElementChild;
      first = content.firstElementChild as HTMLElement | null;
      top = first?.offsetTop ?? 0;
      if (waiting.current?.()) { waiting.current = null; stick.current?.stopScroll(); }
      if (added && !adding.current) stop();
    });
    observer.observe(content);
    return stop;
  }, [stick]);
  // A jump leaves the newest message, so the list must stop holding its end.
  const jump = useCallback((go: () => boolean) => { stick.current?.stopScroll(); waiting.current = go() ? null : go; }, [stick]);
  return { shown: more ? entries.slice(-count) : entries, jump };
}
