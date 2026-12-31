// Shared by the notification browser tests: a phone page, a stubbed push subscription, a fixture push sender and the thread menu.
import { createECDH, randomBytes } from "node:crypto";
import { join } from "node:path";
import { activityTopic } from "../../lib/config.ts";
import { buildActivity } from "../../lib/activity.ts";
import { createPush } from "../../web/server/push.ts";
import { tempDir } from "./tmp.mjs";

export const PHONE = { width: 390, height: 844 };

/** A Web Push sender with its own scratch keys; allowHttp lets a local endpoint take deliveries. */
export function fixturePush(t) {
  return createPush({ dir: join(tempDir(t, "temmo-push-"), "push"), subject: "mailto:temmo@localhost.invalid", allowHttp: true, log: () => {} });
}

/** A subscription's private and public halves, as a browser makes them. */
export function browserKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } };
}

/**
 * Headless Chrome reaches no push service and reports notifications as denied, so both are stubbed in the page:
 * Notification.permission says granted, and pushManager holds a made-up subscription. The rest of the page is real.
 */
export async function stubPush(context, { endpoint = "http://127.0.0.1:9/stub", keys = browserKeys().keys } = {}) {
  await context.addInitScript(({ endpoint, keys }) => {
    let held = null;
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Notification.requestPermission = async () => "granted";
    PushManager.prototype.getSubscription = async () => held;
    PushManager.prototype.subscribe = async options => {
      held = { endpoint, options: { applicationServerKey: new Uint8Array(options.applicationServerKey).buffer }, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => { held = null; return true; } };
      return held;
    };
  }, { endpoint, keys });
}

/** Fresh activity from the fixture's UI redesign thread, so it counts as working for the next minute. */
export function keepWorking(fixture) {
  const [peer, session] = fixture.threads[0].leadSession.split("#");
  const cfg = { project: fixture.project, stateDir: fixture.stateDir, peer, session };
  fixture.inject(activityTopic(fixture.project), buildActivity(cfg, peer, { type: "tool_call", tool: "Bash", callId: "fresh" + Date.now(), input: { command: "npm test" } }, new Date().toISOString()).message);
}
