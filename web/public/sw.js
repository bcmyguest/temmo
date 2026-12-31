// Temmo service worker: shows Web Push notifications, answers an approval from its buttons, and opens the UI at the item's thread on tap.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

// The notification button's action to the approval decision the card posts; any other action sends nothing.
const DECISIONS = new Map([["allow", "allow"], ["deny", "deny"]]);
const ANSWER_MS = 20_000;
const DONE = { allow: "Allowed", deny: "Denied" };

// Shows or replaces the notification by its tag; a tap on it still opens the thread.
function show(data, title, body, actions = []) {
  return self.registration.showNotification(title, {
    body, tag: data.tag, renotify: false, requireInteraction: false, actions, data: { url: data.url || "/", project: data.project, id: data.tag },
  });
}

// Posts the card's own one-time decision, with the page's sign-in and origin: no token, no grant.
async function decide(data, action) {
  const decision = DECISIONS.get(action);
  if (!decision || !data.project || !data.tag) return;
  const who = data.session ? " · " + data.session : "";
  await show(data, "Sending…" + who, "");
  // A redirect ends at another page's 200, which is no answer; a hung request must still tell the operator.
  let res;
  try {
    res = await fetch("/api/approve", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project: data.project, id: data.tag, decision }),
      redirect: "error", signal: AbortSignal.timeout(ANSWER_MS),
    });
  } catch {
    return show(data, "Not sent" + who, "Open the thread to answer.");
  }
  if (res.ok) return show(data, DONE[decision] + who, "");
  if (res.status === 409) return show(data, "Already answered or expired" + who, "Open the thread to see it.");
  return show(data, "Refused" + who, "Open the thread to see why.");
}

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  const tag = typeof data.tag === "string" && data.tag ? data.tag : undefined;
  const important = data.important === true;
  const actions = Array.isArray(data.actions) ? data.actions.slice(0, 2) : [];
  event.waitUntil(self.registration.showNotification(String(data.title || "Temmo"), {
    body: String(data.body || ""), tag, renotify: Boolean(tag && important), requireInteraction: important, actions,
    data: { url: typeof data.url === "string" ? data.url : "/", project: data.project, session: data.session, id: tag },
  }));
});

self.addEventListener("notificationclick", event => {
  // An answer replaces the notification by its tag: close() lands late in Chrome and would remove the replacement.
  if (event.action) {
    event.waitUntil(decide({ ...event.notification.data, tag: event.notification.tag }, event.action));
    return;
  }
  event.notification.close();
  let url = new URL(event.notification.data?.url || "/", self.location.origin);
  if (url.origin !== self.location.origin) url = new URL("/", self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (!open) return self.clients.openWindow(url.href);
    await open.focus();
    open.postMessage({ type: "temmo-open", hash: url.hash });
  })());
});

// The push service rotated the subscription: subscribe again with the same key and tell the server.
self.addEventListener("pushsubscriptionchange", event => {
  event.waitUntil((async () => {
    const key = event.oldSubscription?.options?.applicationServerKey;
    const subscription = event.newSubscription || (key && await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
    if (!subscription) return;
    const post = (method, body) => fetch("/api/push/subscribe", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (event.oldSubscription) await post("DELETE", { endpoint: event.oldSubscription.endpoint }).catch(() => {});
    await post("POST", { subscription: subscription.toJSON() });
  })());
});
