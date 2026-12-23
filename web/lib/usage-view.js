// Plan usage as Home shows it: a bar per account and window, and the warning before a limit card opens.
import { HARNESS_LABELS } from "./new-session.js";

// Nothing re-reads an idle account, and other devices use the same plan, so an older reading may be low.
export const STALE_MS = 30 * 60_000;
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** A duration in its two largest units: "3 d 4 h", "2 h 5 min", "4 min". */
export function span(ms) {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  if (minutes >= DAY / MINUTE) return `${Math.floor(minutes * MINUTE / DAY)} d ${Math.floor(minutes * MINUTE % DAY / HOUR)} h`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

/**
 * {bars, silent}: a bar for each window still open at `now`, and the labels of harnesses with no reading.
 * @param {any} usage the snapshot's accountUsage; absent off Home and on a hosted UI
 * @param {number} now
 */
export function usageView(usage, now) {
  const { warnPercent, harnesses } = usage ?? { harnesses: [] };
  const bars = [], silent = [];
  for (const { harness, windows } of harnesses) {
    const label = HARNESS_LABELS[harness] || harness;
    const open = windows.filter(({ resetsAt }) => resetsAt === null || resetsAt > now);
    if (!open.length) silent.push(label);
    for (const { key, name, percent, resetsAt, at } of open) {
      const stale = now - at > STALE_MS;
      bars.push({
        id: harness + ":" + key, title: `${label} ${name}`, percent: Math.floor(percent), fill: Math.min(100, percent),
        reset: resetsAt === null ? "no reset time reported" : "resets in " + span(resetsAt - now),
        stale: stale ? `stale, read ${span(now - at)} ago` : "",
        // A stale reading with no reset may belong to a window that has already ended.
        warn: percent >= warnPercent && !(stale && resetsAt === null),
      });
    }
  }
  return { bars, silent };
}
