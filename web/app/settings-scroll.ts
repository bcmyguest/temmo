import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { views } from "@/lib/view-memory";

// Any of these means the reader has taken the page over, so it stops holding a group in place.
const TAKES_OVER = ["wheel", "touchstart", "pointerdown", "keydown"];
// Space in px between the search bar and the group under it.
const GAP = 4;
const groupIn = (box: HTMLElement | null, id: string) => box?.querySelector<HTMLElement>(`[data-settings-group="${id}"]`);

/**
 * Puts a group's heading at the top with focus on it, and keeps it there while the groups above it load, until the reader
 * scrolls, taps or types. present is false while the group is not on the page yet. current is the group in view.
 */
export function useGroupScroll(box: RefObject<HTMLDivElement | null>, target: { id: string }, present: boolean) {
  const [current, setCurrent] = useState("");
  const held = useRef("");
  useEffect(() => {
    const group = present ? groupIn(box.current, target.id) : null;
    if (!group) return;
    held.current = target.id;
    setCurrent(target.id);
    group.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    // scrollIntoView would also scroll the page around the box and take the header with it.
    const watch = new ResizeObserver(() => {
      const bar = box.current?.querySelector("[role=search]");
      if (box.current && bar) box.current.scrollTop += group.getBoundingClientRect().top - box.current.getBoundingClientRect().top - bar.clientHeight - GAP;
    });
    watch.observe(group.parentElement as HTMLElement);
    const stop = () => { held.current = ""; watch.disconnect(); };
    for (const type of TAKES_OVER) window.addEventListener(type, stop, { capture: true, passive: true, once: true });
    return () => { stop(); for (const type of TAKES_OVER) window.removeEventListener(type, stop, { capture: true }); };
  }, [box, target, present]);
  const look = useCallback(() => {
    const page = box.current;
    if (!page || held.current) return;
    const groups = [...page.querySelectorAll<HTMLElement>("[data-settings-group]:not([hidden])")];
    const line = page.getBoundingClientRect().top + page.clientHeight / 3;
    const atEnd = page.scrollTop > 0 && page.scrollHeight - page.scrollTop - page.clientHeight <= 1;
    const seen = atEnd ? groups.at(-1) : groups.filter(group => group.getBoundingClientRect().top <= line).at(-1);
    setCurrent((seen ?? groups[0])?.dataset.settingsGroup || "");
  }, [box]);
  return { current, look };
}

/** Reserves a setting's height while its data loads: the height it had last time in this tab, or the guess before that. */
export function useHeldHeight(key: string, guess: number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.setProperty("--held", views.get("height " + key, guess) + "px");
    const watch = new ResizeObserver(() => {
      if (node.offsetHeight && !node.querySelector("[data-loading]")) views.set("height " + key, node.offsetHeight);
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [key, guess]);
  return ref;
}
