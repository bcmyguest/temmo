// Relative ages, always rounded down, so one moment reads the same on every page.

/** The age of a timestamp in the largest whole unit: "12s", "5m", "3h", "2d". */
export function ageOf(at, now) {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

/** The age in words: "never" without a timestamp, "just now" under 15 seconds, else "5m ago". */
export function ago(at, now) {
  if (!at) return "never";
  return now - at < 15_000 ? "just now" : ageOf(at, now) + " ago";
}
