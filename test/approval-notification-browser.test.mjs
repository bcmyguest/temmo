// A permission request end to end in Chrome: the server's encrypted push, delivered to the registered sw.js, its button's POST, and one reply on the bus.
// The push service is a local endpoint here: the test decrypts what it got and hands it to Chrome with DevTools. Headless Chrome draws no
// notification to click, so the test dispatches the click event inside the real service worker.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { broadcastTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { PHONE, browserKeys, fixturePush } from "./helpers/push-browser.mjs";

// web-push's own decryption, which a browser does before it wakes the worker.
const ece = createRequire(createRequire(import.meta.url).resolve("web-push"))("http_ece");
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const DEADLINE_MS = 30_000;

async function until(read, what) {
  const end = Date.now() + DEADLINE_MS;
  for (;;) {
    const value = await read();
    if (value) return value;
    assert.ok(Date.now() < end, "timed out: " + what);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

test("Allow once on a delivered push settles the request once; a second tap and a cut command settle nothing", browserTest, async (t) => {
  const { ecdh, auth, keys } = browserKeys();
  const payloads = [];
  const service = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    payloads.push(JSON.parse(ece.decrypt(Buffer.concat(chunks), { version: "aes128gcm", privateKey: ecdh, authSecret: auth.toString("base64url") }).toString()));
    res.writeHead(201).end();
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => service.close());
  const push = fixturePush(t);
  const fixture = await phoneFixture({ peers: "claude,codex", push });
  t.after(() => fixture.close());
  push.subscribe({ endpoint: `http://127.0.0.1:${service.address().port}/push`, keys });

  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ["--headless=new"], ignoreDefaultArgs: ["--headless"] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: PHONE });
  await context.grantPermissions(["notifications"], { origin: fixture.url });
  const page = await context.newPage();
  const devtools = await context.newCDPSession(page);
  const versions = [];
  devtools.on("ServiceWorker.workerVersionUpdated", event => versions.push(...event.versions));
  await devtools.send("ServiceWorker.enable");
  await page.goto(fixture.url + "/#home");
  const { registrationId } = await until(() => versions.find(item => item.status === "activated" && item.scriptURL.endsWith("/sw.js")), "the service worker to activate");
  const worker = await until(() => context.serviceWorkers().find(item => item.url().endsWith("/sw.js")), "the service worker");

  const request = (id, fields) => fixture.inject(broadcastTopic(fixture.project), JSON.stringify({
    v: 1, kind: "approval", from: "claude", session: fixture.address.split("#")[1], harness: "claude", id, tool: "Bash", expiresAt: Date.now() + 120_000, ...fields,
  }));
  const arrive = async (id) => {
    const payload = await until(() => payloads.find(item => item.tag === id), "the push for " + id);
    await devtools.send("ServiceWorker.deliverPushMessage", { origin: fixture.url, registrationId, data: JSON.stringify(payload) });
    return until(() => shown(id), "the notification for " + id);
  };
  const shown = id => worker.evaluate(async tag => {
    const [note] = await self.registration.getNotifications({ tag });
    return note ? { title: note.title, body: note.body, actions: note.actions.map(item => item.title) } : null;
  }, id);
  const titled = async (id, title) => {
    let last;
    await until(async () => { last = await shown(id); return title.test(last?.title || ""); }, title).catch(error => { throw new Error(`${error.message}; shown: ${JSON.stringify(last)}`); });
  };
  const tap = (id, action) => worker.evaluate(async ([tag, action]) => {
    const [notification] = await self.registration.getNotifications({ tag });
    self.dispatchEvent(new NotificationEvent("notificationclick", { notification, action }));
  }, [id, action]);
  const replies = id => fixture.published().filter(([, message]) => message.startsWith("reply " + id));

  const id = "abcdef0123aa";
  request(id, { summary: "npm test -- cart", glance: true });
  const note = await arrive(id);
  assert.equal(note.body, "npm test -- cart");
  assert.deepEqual(note.actions, ["Allow once", "Deny"]);

  await tap(id, "allow");
  await titled(id, /^Allowed/);
  assert.deepEqual(replies(id), [[broadcastTopic(fixture.project), `reply ${id} allow`]]);
  await tap(id, "deny");
  await titled(id, /^Already answered/);
  assert.equal(replies(id).length, 1, "one reply on the bus");

  const second = "abcdef0123ab";
  request(second, { summary: "echo ok" });
  assert.deepEqual((await arrive(second)).actions, [], "a request whose sender did not vouch for the summary");
  const third = "abcdef0123ac";
  request(third, { summary: "rm -rf build", glance: true });
  assert.deepEqual((await arrive(third)).actions, [], "the server reads the command itself");

  // A server that is gone: the tap says so and nothing settles.
  const fourth = "abcdef0123ad";
  request(fourth, { summary: "npm run lint", glance: true });
  await arrive(fourth);
  await context.setOffline(true);
  await tap(fourth, "allow");
  await titled(fourth, /^Not sent/);
  assert.equal(replies(fourth).length, 0);
});
