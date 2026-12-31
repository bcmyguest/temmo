"use client";
// The browser's or the Android app's push state and its actions: the header bell and the Settings page share it.
import { useEffect, useRef, useState } from "react";
import { Bell, BellOff, BellRing } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { openOnPhone } from "@/lib/phone-history";
import { APP_HINTS, APP_LABELS, appChannel, connectAppPush } from "@/lib/app-push";
import { subscriptionUsesKey } from "@/lib/alert-level";
import { call, ensurePush, keyBytes, setAppConnection, supported } from "@/lib/push-enable";

export const STATES = {
  loading: ["checking", Bell], off: ["off", Bell], on: ["on", BellRing],
  blocked: ["blocked by browser", BellOff], unsupported: ["unsupported", BellOff], install: ["needs Home Screen app", BellOff],
};
export const HINTS = {
  blocked: "Allow notifications for this site in the browser's site settings, then reload.",
  unsupported: "This browser cannot receive push notifications here. Use Chrome or Firefox over the HTTPS address.",
  install: "On iPhone or iPad, add Temmo to the Home Screen and open it from there.",
};

/** Push before the browser or the app has answered. */
export const PUSH_LOADING = { state: "loading", busy: false, app: { current: null } };

const apple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) && !navigator.standalone;

const sameKey = subscriptionUsesKey;

// A tapped notification shows its item's thread in the open page.
function openItem(hash) {
  if (window.matchMedia("(min-width: 768px)").matches) location.hash = hash; else openOnPhone(hash.slice(1));
}

/** The label, hint and icon for a push state: the Android app's wording while its connection is up. */
export function pushText(state, app) {
  const [browserLabel, Icon] = STATES[state];
  return { label: (app && APP_LABELS[state]) || browserLabel, hint: (app && APP_HINTS[state]) || HINTS[state], Icon };
}

/** Held once, by the console: it answers a tapped notification and renews the subscription on every screen. */
export function usePushState() {
  const [state, setState] = useState("loading");
  const [busy, setBusy] = useState(false);
  // The Android app's push connection; null in a browser.
  const app = useRef(null);

  useEffect(() => {
    const channel = appChannel();
    if (channel) {
      const connection = connectAppPush(channel, { call, onState: setState, onOpen: openItem });
      app.current = connection;
      setAppConnection(connection);
      connection.load().catch(() => setState(current => current === "loading" ? "off" : current));
      return () => { app.current = null; setAppConnection(null); connection.close(); };
    }
    if (!supported()) { setState(apple() ? "install" : "unsupported"); return; }
    let live = true;
    // A tapped notification asks an open tab to show the item's thread.
    const onMessage = event => {
      const hash = event.data?.type === "temmo-open" && event.data.hash;
      if (typeof hash !== "string" || !hash.startsWith("#")) return;
      openItem(hash);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    navigator.serviceWorker.register("/sw.js", { scope: "/" })
      .then(reg => reg.pushManager.getSubscription())
      .then(async sub => {
        if (!live) return;
        if (Notification.permission === "denied") return setState("blocked");
        if (!sub || Notification.permission !== "granted") return setState("off");
        // A subscription made with an older VAPID key can never be delivered to; replace it before claiming "on".
        const { publicKey } = await call("GET", "key").catch(() => ({}));
        const key = publicKey ? keyBytes(publicKey) : null;
        if (key && !sameKey(sub, key)) {
          await sub.unsubscribe().catch(() => {});
          sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => null);
          if (!live) return;
          if (!sub) return setState("off");
        }
        setState("on");
        // The server drops subscriptions the push service reports gone; resend so it holds this one.
        await call("POST", "subscribe", { subscription: sub.toJSON() }).catch(() => {});
      })
      .catch(() => live && setState("unsupported"));
    return () => { live = false; navigator.serviceWorker.removeEventListener("message", onMessage); };
  }, []);

  async function viaApp(action, done, failed) {
    setBusy(true);
    try {
      const next = await app.current[action]();
      if (action !== "enable" || next === "on") toast.success(done);
    } catch (err) {
      toast.error(failed + ": " + err.message);
    } finally {
      setBusy(false);
    }
  }

  async function enable() {
    if (app.current) return viaApp("enable", "Notifications on", "Notifications failed");
    setBusy(true);
    try {
      const permission = await ensurePush();
      if (permission !== "granted") { setState(permission === "denied" ? "blocked" : "off"); return; }
      setState("on");
      toast.success("Notifications on");
    } catch (err) {
      toast.error("Notifications failed: " + err.message);
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    if (app.current) return viaApp("disable", "Notifications off", "Could not turn notifications off");
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) {
        await call("DELETE", "subscribe", { endpoint: sub.endpoint }).catch(() => {});
        await sub.unsubscribe();
      }
      setState("off");
      toast.success("Notifications off");
    } catch (err) {
      toast.error("Could not turn notifications off: " + err.message);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    if (app.current) return viaApp("test", "Test sent", "Test failed");
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (!sub) throw new Error("this browser is not subscribed");
      await call("POST", "test", { endpoint: sub.endpoint });
      toast.success("Test sent");
    } catch (err) {
      toast.error("Test failed: " + err.message);
    } finally {
      setBusy(false);
    }
  }
  return { state, busy, app, enable, disable, test };
}

/** Turn on, Send test and Turn off, for the Settings page's Notifications group; push is the console's usePushState. */
export function PushSettings({ push }) {
  const { state, busy, app, enable, disable, test } = push;
  const { label, hint, Icon } = pushText(state, app.current);
  return <div data-loading={state === "loading" ? "" : undefined} className="flex flex-col gap-2">
    <p className="flex items-center gap-2 text-sm"><Icon aria-hidden className="size-4"/>{app.current ? "App push" : "Browser push"}: {label}</p>
    {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    <div className="flex flex-wrap gap-2 empty:hidden">
      {state === "off" && <Button variant="outline" className="min-h-11" disabled={busy} onClick={enable}>Turn on</Button>}
      {state === "on" && <>
        <Button variant="outline" className="min-h-11" disabled={busy} onClick={test}>Send test</Button>
        <Button variant="outline" className="min-h-11" disabled={busy} onClick={disable}>Turn off</Button>
      </>}
    </div>
  </div>;
}
