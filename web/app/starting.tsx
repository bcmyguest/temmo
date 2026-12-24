// What a phone shows until the app's own scripts run (docs/phone-ui.md "Starting"). Nothing here may need those scripts.

/** How long a start may take before the page offers a reload. */
const SLOW_MS = 15_000;
/** A second failure this soon after the automatic reload shows the message instead of reloading again. */
const RETRY_WINDOW_MS = 60_000;

// Runs inline, before and without every other script. It acts only while [data-starting] is on the page.
const watch = `(() => {
  const KEY = "temmo-start-retry";
  const starting = () => document.querySelector("[data-starting]");
  const show = part => starting()?.querySelectorAll("[data-start-part]").forEach(el => { el.hidden = el.dataset.startPart !== part; });
  // cache: "reload" replaces a bad saved copy; a plain reload would use it again.
  const reload = async () => {
    show("loading");
    const urls = [...document.querySelectorAll("script[src]")].map(el => el.src).filter(src => src.startsWith(location.origin));
    try {
      const answers = await Promise.all(urls.map(url => fetch(url, { cache: "reload" })));
      if (answers.some(answer => answer.status >= 500)) throw new Error("server");
      location.reload();
    } catch { show("failed"); }
  };
  let failed = false;
  addEventListener("error", event => {
    if (failed || event.target?.tagName !== "SCRIPT" || !starting()) return;
    failed = true;
    let last = Date.now();
    try { last = Number(sessionStorage.getItem(KEY)); sessionStorage.setItem(KEY, String(Date.now())); } catch {}
    if (Date.now() - last > ${RETRY_WINDOW_MS}) reload(); else show("failed");
  }, true);
  addEventListener("click", event => { if (event.target?.closest?.("[data-start-reload]")) reload(); });
  setTimeout(() => { if (!failed) show("slow"); }, ${SLOW_MS});
})();`;

export function StartWatch({ nonce }: { nonce?: string }) {
  return <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: watch }}/>;
}

const reloadButton = <button type="button" data-start-reload="" className="mt-4 min-h-11 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Reload</button>;

export function Starting() {
  return <main data-starting="" className="grid min-h-dvh place-items-center px-6 text-center" aria-live="polite">
    <p data-start-part="loading" className="text-sm text-muted-foreground">Loading Temmo…</p>
    <div data-start-part="slow" hidden>
      <p className="text-base font-medium">Still loading</p>
      <p className="mt-1 text-sm text-muted-foreground">The connection to your computer is slow.</p>
      {reloadButton}
    </div>
    <div data-start-part="failed" hidden>
      <p className="text-base font-medium">Temmo didn’t load</p>
      <p className="mt-1 text-sm text-muted-foreground">Check that this device can reach your computer, then reload.</p>
      {reloadButton}
    </div>
  </main>;
}
