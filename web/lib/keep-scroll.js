import { views } from "./view-memory.js";

const BOX = "[data-keep-scroll]";
const TAKES_OVER = ["wheel", "touchstart", "pointerdown", "keydown"];

/**
 * A ref for a page whose scrolling boxes carry data-keep-scroll: each opens where it was left, on Back and after a
 * reload. Rows can arrive after the box, so a box that is still too short is tried again until the operator scrolls.
 */
export function keepScroll(root, memory = views) {
  const keys = new WeakMap(), waiting = new Map();
  const keyOf = box => ["scroll", root.dataset.keepIn, box.dataset.keepScroll].filter(Boolean).join(" ");
  function restore() {
    for (const box of [root, ...root.querySelectorAll(BOX)]) {
      if (!box.matches(BOX) || keys.get(box) === keyOf(box)) continue;
      const top = memory.get(keyOf(box), 0);
      if (top || keys.has(box)) waiting.set(box, top);
      keys.set(box, keyOf(box));
    }
    for (const [box, top] of waiting) {
      box.scrollTop = top;
      if (!box.isConnected || Math.abs(box.scrollTop - top) <= 1) waiting.delete(box);
    }
  }
  const save = ({ target }) => { if (keys.has(target) && !waiting.has(target)) memory.set(keyOf(target), target.scrollTop || undefined); };
  const takeOver = () => waiting.clear();
  const observer = new MutationObserver(restore);
  restore();
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ["data-keep-scroll"] });
  root.addEventListener("scroll", save, { capture: true, passive: true });
  for (const name of TAKES_OVER) root.addEventListener(name, takeOver, { capture: true, passive: true });
  return () => {
    observer.disconnect();
    root.removeEventListener("scroll", save, { capture: true });
    for (const name of TAKES_OVER) root.removeEventListener(name, takeOver, { capture: true });
  };
}
