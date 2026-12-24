// What a phone shows until the app's own scripts run (docs/phone-ui.md "Starting"). Nothing here may need those scripts.

/** How long a start or a reload may take before the page offers the button. */
const SLOW_MS = 15_000;
/** Between tries while the server restarts, as it does on every deploy. */
const RETRY_MS = 1_500;

// Runs inline, before and without every other script. It acts only while [data-starting] is on the page.
const watch = `(() => {
  const KEY = "temmo-start-retried";
  const starting = () => document.querySelector("[data-starting]");
  const show = part => starting()?.querySelectorAll("[data-start-part]").forEach(el => { el.hidden = el.dataset.startPart !== part; });
  // cache: "reload" replaces a bad saved copy; a plain reload would use it again.
  const fetchAll = async signal => {
    const urls = [...document.querySelectorAll("script[src]")].map(el => el.src).filter(src => src.startsWith(location.origin));
    const answers = await Promise.all(urls.map(url => fetch(url, { cache: "reload", signal }).then(async answer => { await answer.arrayBuffer(); return answer.status; })));
    if (answers.some(status => status >= 500)) throw new Error("server");
  };
  let busy = false;
  const reload = async () => {
    if (busy) return;
    busy = true;
    show("loading");
    const end = Date.now() + ${SLOW_MS}, signal = AbortSignal.timeout(${SLOW_MS});
    for (;;) {
      try { await fetchAll(signal); location.reload(); return; } catch {}
      if (Date.now() + ${RETRY_MS} > end) break;
      await new Promise(done => setTimeout(done, ${RETRY_MS}));
    }
    busy = false;
    show("failed");
  };
  // One automatic reload per tab until a start succeeds; without storage, none.
  const firstTime = () => {
    try {
      if (sessionStorage.getItem(KEY)) return false;
      sessionStorage.setItem(KEY, "1");
      return sessionStorage.getItem(KEY) === "1";
    } catch { return false; }
  };
  let failed = false;
  const fail = () => {
    if (failed || !starting()) return;
    failed = true;
    if (firstTime()) reload(); else show("failed");
  };
  addEventListener("error", event => {
    if (event.target?.tagName !== "SCRIPT") return;
    if (document.readyState === "loading") addEventListener("DOMContentLoaded", fail, { once: true }); else fail();
  }, true);
  addEventListener("click", event => { if (event.target?.closest?.("[data-start-reload]")) reload(); });
  setTimeout(() => {
    if (!starting()) { try { sessionStorage.removeItem(KEY); } catch {} }
    else if (!failed && !busy) show("slow");
  }, ${SLOW_MS});
})();`;

export function StartWatch({ nonce }: { nonce?: string }) {
  return <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: watch }}/>;
}

const reloadButton = <button type="button" data-start-reload="" className="mt-4 min-h-11 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Reload</button>;

export function Starting() {
  return <main data-starting="" className="grid min-h-dvh place-items-center px-6 text-center">
    <p role="status" data-start-part="loading" className="text-sm text-muted-foreground">Loading Temmo…</p>
    <div role="status" data-start-part="slow" hidden>
      <p className="text-base font-medium">Still loading</p>
      <p className="mt-1 text-sm text-balance text-muted-foreground">This is taking longer than usual. Keep waiting, or reload to start again.</p>
      {reloadButton}
    </div>
    <div role="status" data-start-part="failed" hidden>
      <p className="text-base font-medium">Temmo didn’t load</p>
      <p className="mt-1 text-sm text-balance text-muted-foreground">Make sure Temmo is running on your computer and this device can reach it, then reload.</p>
      {reloadButton}
    </div>
  </main>;
}
