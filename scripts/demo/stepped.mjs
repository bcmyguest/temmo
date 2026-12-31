/**
 * A clock the recorder moves by hand. The recorder draws 3D in software, too slowly to film live, so a filmed page stands
 * still between pictures: step() moves its time on, lets it draw and takes a picture. Played back, the page runs
 * at its own speed. Runs in the page; it covers frames, timers, dates and CSS animations.
 */
const PICTURE_MS = 1000 / 30;
// A page draws this many frames for each picture, as on a 60 Hz phone, so it never sees itself as slow.
const DRAWS = 2;

/** Installs the clock in every page but the UI's own; a page's time starts at 0 and moves only with demoStep, so every recording shows the same moments. */
export function installClock(uiOrigin) {
  if (location.origin === uiOrigin) return;
  const RealDate = Date, epoch = RealDate.now(), realFrame = requestAnimationFrame.bind(window);
  let now = 0, nextId = 1, painters = new Map();
  const timers = new Map();
  const run = (fn, ...args) => { try { fn(...args); } catch (error) { reportError(error); } };
  const moveTo = (to) => {
    for (;;) {
      const [id, due] = [...timers].filter(([, timer]) => timer.at <= to).sort((a, b) => a[1].at - b[1].at)[0] ?? [];
      if (!due) break;
      now = Math.max(now, due.at);
      if (due.every) due.at = now + due.every; else timers.delete(id);
      run(due.fn, ...due.args);
    }
    now = to;
    const due = painters;
    painters = new Map();
    for (const paint of due.values()) run(paint, now);
  };
  const add = (every) => (fn, ms = 0, ...args) => { const wait = Math.max(1, Number(ms) || 0); timers.set(nextId, { at: now + wait, every: every && wait, fn, args }); return nextId++; };
  window.setTimeout = add(false);
  window.setInterval = add(true);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (paint) => { painters.set(nextId, paint); return nextId++; };
  window.cancelAnimationFrame = (id) => { painters.delete(id); };
  performance.now = () => now;
  window.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [epoch + now])); } static now() { return Math.round(epoch + now); } };
  window.demoStep = (ms) => {
    for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = Number(animation.currentTime) + ms; }
    moveTo(now + ms);
    // The browser shows what was drawn before the next draw or picture.
    return new Promise((shown) => { realFrame(() => realFrame(shown)); });
  };
}

const draw = (tab, draws) => tab.evaluate(async ([count, frame]) => { for (let i = 0; i < count; i++) await window.demoStep(frame); }, [draws, PICTURE_MS / DRAWS]);

/** Moves tab on by ms without a picture. */
export const skip = (tab, ms) => draw(tab, Math.round(ms / PICTURE_MS) * DRAWS);

/** Moves tab on by ms, one picture at a time; act(share of ms gone) runs before each, and save gets it with its time from the start. */
export async function step(tab, ms, save, act) {
  for (let n = 1; n <= Math.round(ms / PICTURE_MS); n++) {
    await act?.(n * PICTURE_MS / ms);
    await draw(tab, DRAWS);
    await save(await tab.screenshot({ type: "png" }), (n - 1) * PICTURE_MS);
  }
}
