// Plan usage as Home shows it: a bar per account and window, and the warning before a limit card opens.
import { HARNESS_LABELS } from "./new-session.js";

// The runner reads a plan every 2 minutes while Home is open (runner/usage-poll.ts), so an older reading missed two reads.
export const STALE_MS = 5 * 60_000;
// A reading with no reset time counts for this long; a 5-hour window has ended well before it.
const NO_RESET_KEEP_MS = 24 * 60 * 60_000;
// No real Codex report has confirmed that usedPercent runs 0 to 100.
const UNVERIFIED = ["codex"];
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** A duration in its two largest units: "3 d 4 h", "2 h 5 min", "4 min". */
export function span(ms) {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  if (minutes >= DAY / MINUTE) return `${Math.floor(minutes * MINUTE / DAY)} d ${Math.floor(minutes * MINUTE % DAY / HOUR)} h`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

/**
 * {bars, unreadable, ended, silent}: a bar for each window still open at `now`, the titles of open windows with no
 * readable percent, the labels of harnesses whose readings have all ended, and of those that never reported.
 * @param {any} usage the snapshot's accountUsage; absent off Home and on a hosted UI
 * @param {number} now
 */
export function usageView(usage, now) {
  const { warnPercent, harnesses } = usage ?? { harnesses: [] };
  const bars = [], unreadableTitles = [], ended = [], silent = [];
  for (const { harness, windows } of harnesses) {
    const label = HARNESS_LABELS[harness] || harness;
    const open = windows.filter(({ resetsAt, at }) => resetsAt === null ? now - at < NO_RESET_KEEP_MS : resetsAt > now);
    if (!open.length) (windows.length ? ended : silent).push(label);
    for (const { key, name, limit, percent, unreadable, resetsAt, at } of open) {
      const title = `${label} ${name}${limit && " · " + limit}`;
      if (percent === null) { unreadableTitles.push(title); continue; }
      const stale = now - at > STALE_MS;
      bars.push({
        id: harness + ":" + key, title, percent: Math.floor(percent), fill: Math.min(100, percent),
        reset: resetsAt === null ? "no reset time reported" : "resets in " + span(resetsAt - now),
        unreadable: unreadable ? `latest report unreadable, value from ${span(now - at)} ago` : "",
        stale: stale && !unreadable ? `stale, read ${span(now - at)} ago` : "",
        unverified: UNVERIFIED.includes(harness) ? "percent unverified" : "",
        // A stale reading with no reset may belong to a window that has already ended.
        warn: percent >= warnPercent && !(stale && resetsAt === null),
      });
    }
  }
  return { bars, unreadable: unreadableTitles, ended, silent };
}
