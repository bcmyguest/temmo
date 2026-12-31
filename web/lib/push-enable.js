import { subscriptionUsesKey } from "./alert-level.js";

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
