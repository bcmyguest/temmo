// The connection's light: off, yellow while the page reconnects by itself, red when it is down, green for a moment once it is back.

export type Light = "off" | "yellow" | "red" | "green";
/** unanswered: yellow only because the first attempt has no answer yet; nothing failed. */
export type Connection = { light: Light; since: number; reason: string; unanswered?: true };

// A drop is retried after 0.5 s, so one that heals at the first try stays under this.
export const GRACE_MS = 1_200;
export const DOWN_MS = 30_000;
export const BACK_MS = 1_500;
const OFF: Connection = { light: "off", since: 0, reason: "" };

export function createConnection() {
  let state = OFF;
  let lostAt = 0;
  let broken = false;
  let paused = false;
  let timers: ReturnType<typeof setTimeout>[] = [];
  const subscribers = new Set<() => void>();

  function show(light: Light, reason = "") {
    state = light === "off" ? OFF : { light, since: lostAt, reason, ...(light === "yellow" && !broken ? { unanswered: true } : {}) };
    for (const notify of subscribers) notify();
  }
  function clear() { timers.forEach(clearTimeout); timers = []; }
  function arm() {
    clear();
    if (paused || state.light === "red") return;
    if (state.light !== "yellow") timers.push(setTimeout(() => show("yellow"), GRACE_MS));
    timers.push(setTimeout(() => show("red"), DOWN_MS));
  }

  return {
    subscribe(notify: () => void) { subscribers.add(notify); return () => { subscribers.delete(notify); }; },
    snapshot: () => state,
    /** A new attempt that has no answer yet: slow is not broken, but the light counts from here. */
    asked() {
      if (lostAt) return;
      lostAt = Date.now();
      if (state.light === "green") show("off");
      arm();
    },
    /** An attempt or a live stream failed. */
    lost() {
      const unanswered = !broken;
      broken = true;
      if (state.light === "yellow" && unanswered) show("yellow");
      this.asked();
    },
    /** The server answers. A light already shown waits for up(), so it never turns green before the page is current. */
    reached() {
      if (state.light !== "off") return;
      clear();
      lostAt = 0;
      broken = false;
    },
    /** The page is current again. */
    up() {
      if (!lostAt) return;
      clear();
      const shown = state.light !== "off";
      if (shown) { show("green"); timers.push(setTimeout(() => show("off"), BACK_MS)); }
      lostAt = 0;
      broken = false;
    },
    /** Red at once: a manual retry failed, or the server gave an answer that a retry cannot fix, named by reason. */
    failed(reason = "") {
      lostAt ||= Date.now();
      broken = true;
      clear();
      show("red", reason);
    },
    /** A hidden page tries nothing worth counting: the grace and the 30 s start again when it is seen. */
    pause() { paused = true; if (lostAt) clear(); },
    resume() { paused = false; if (lostAt) arm(); },
    reset() { clear(); lostAt = 0; broken = false; paused = false; show("off"); },
  };
}

export const connection = createConnection();
