// The since card's times (docs/phone-ui.md): today reads "14:01"; a time not today names the day, "Mon 14:01";
// more than six days back also shows the date, so a mark from last week stays readable.
const DAY = 86_400_000;

const dayIndex = (at, options) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { ...options, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(at)).map(part => [part.type, part.value]));
  return Math.floor(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / DAY);
};

/** Formats one moment for the since card: `sinceTime(at, now, { locale, timeZone })`. */
export function sinceTime(at, now = Date.now(), { locale, timeZone } = {}) {
  const then = new Date(at);
  const days = dayIndex(now, { timeZone }) - dayIndex(at, { timeZone });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(then);
  if (days <= 0) return time;
  const weekday = new Intl.DateTimeFormat(locale, { timeZone, weekday: "short" }).format(then);
  if (days <= 6) return `${weekday} ${time}`;
  return `${weekday}, ${new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric" }).format(then)} ${time}`;
}
