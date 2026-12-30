/**
 * Push in the Android app (docs/android.md). A WebView has no Web Push, so the app subscribes for the page:
 * it injects `window.temmoApp`, a message channel, for this server's origin only, and answers with its state.
 */
const ANSWER_MS = 60_000;

/** The bell's words where the app's differ from a browser's. */
export const APP_LABELS = { blocked: "blocked by Android" };
export const APP_HINTS = {
  blocked: "Allow notifications for Temmo in Android's settings, then open the app again.",
  unsupported: "This phone has no push service. Install a UnifiedPush app such as ntfy, then open Temmo again.",
};

/** The app's channel, or null in a browser. */
export function appChannel(scope = globalThis) {
  return typeof scope.temmoApp?.postMessage === "function" ? scope.temmoApp : null;
}

/**
 * Talks to the app until close(). `call(method, path, body)` reaches /api/push/. Each state the app reports goes to
 * onState, after the server holds the subscription; onOpen gets the hash of a tapped notification.
 */
export function connectAppPush(channel, { call, onState, onOpen, answerMs = ANSWER_MS }) {
  let endpoint = "";
  let waiting = null;

  function settle(error, state) {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    if (error) waiting.reject(error); else waiting.resolve(state);
    waiting = null;
  }

  async function onPush({ state, subscription }) {
    try {
      if (state === "on") await call("POST", "subscribe", { subscription });
      endpoint = state === "on" ? subscription.endpoint : "";
      onState(state);
      settle(null, state);
    } catch (error) {
      onState("off");
      settle(error);
    }
  }

  function onMessage(event) {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data?.type === "push") void onPush(data);
    else if (data?.type === "open" && typeof data.path === "string" && data.path.includes("#")) onOpen(data.path.slice(data.path.indexOf("#")));
  }

  const ask = message => new Promise((resolve, reject) => {
    settle(new Error("Another request took its place"));
    waiting = { resolve, reject, timer: setTimeout(() => settle(new Error("The app gave no answer")), answerMs) };
    channel.postMessage(JSON.stringify(message));
  });
  const serverKey = async () => (await call("GET", "key")).publicKey;

  channel.addEventListener("message", onMessage);
  return {
    /** The state at page load; the app replaces a subscription made with an older server key. */
    async load() { return ask({ type: "push-state", publicKey: await serverKey().catch(() => "") }); },
    async enable() { return ask({ type: "push-on", publicKey: await serverKey() }); },
    async disable() {
      if (endpoint) await call("DELETE", "subscribe", { endpoint }).catch(() => {});
      return ask({ type: "push-off" });
    },
    async test() {
      if (!endpoint) throw new Error("this phone is not subscribed");
      await call("POST", "test", { endpoint });
    },
    close() {
      channel.removeEventListener("message", onMessage);
      settle(new Error("Closed"));
    },
  };
}
