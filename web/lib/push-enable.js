import { subscriptionUsesKey } from "./alert-level.js";
import { appChannel } from "./app-push.js";

// The Android app's push connection while the header bell holds one.
let app = null;

/** Names the app connection ensurePush asks, or null when it closes. */
export function setAppConnection(connection) { app = connection; }

/** Whether this browser has Web Push here: a secure page with a service worker, PushManager and Notification. */
export const supported = () => typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// The browser's push setup: ask for permission, subscribe under the server's key, and send the subscription.
export function keyBytes(base64url) {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "="));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

export async function call(method, path, body) {
  const res = await fetch("/api/push/" + path, body ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { method });
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(result.error || "Request failed");
  return result;
}

// Resolves "granted" once subscribed, or the refusal ("denied" or "default"). Call it from a click, before any other await.
export async function ensurePush() {
  if (appChannel()) {
    if (!app) throw new Error("The app is still connecting. Try again in a moment.");
    const state = await app.enable();
    return state === "on" ? "granted" : state === "blocked" ? "denied" : "default";
  }
  if (!supported()) throw new Error("This browser cannot get notifications here. On an iPhone, add Temmo to the Home Screen first.");
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") return permission;
  const [reg, { publicKey }] = await Promise.all([navigator.serviceWorker.ready, call("GET", "key")]);
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !subscriptionUsesKey(sub, key)) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await call("POST", "subscribe", { subscription: sub.toJSON() });
  return "granted";
}
