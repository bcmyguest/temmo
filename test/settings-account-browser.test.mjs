// The parts of Settings that belong to this device: Alerts, the account and server, and in the Android app its push and Change server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };

/** Opens Settings on a phone; app lists the Android app's features and answers its push channel, login signs someone in. */
async function open(t, { section = "", app, login, threads = false } = {}) {
  const fixture = await phoneFixture({ threads });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  if (app) await page.addInitScript(features => {
    const listeners = new Set();
    window.appMessages = [];
    window.appSays = data => listeners.forEach(listener => listener({ data: JSON.stringify(data) }));
    window.temmoAppFeatures = features;
    window.temmoApp = {
      addEventListener: (_, listener) => listeners.add(listener), removeEventListener: (_, listener) => listeners.delete(listener),
      postMessage: text => {
        const message = JSON.parse(text);
        window.appMessages.push(message);
        if (message.type.startsWith("push-")) setTimeout(() => window.appSays({ type: "push", state: "off" }));
      },
    };
  }, app);
  if (login) {
    let user = { login };
    await page.route("**/api/auth/me", route => route.fulfill({ json: { enabled: true, user } }));
    await page.route("**/api/auth/logout", route => { user = null; return route.fulfill({ json: {} }); });
  }
  await page.goto(`${fixture.url}/#level=settings${section && "&section=" + section}`);
  return { fixture, page };
}

const sent = (page, type) => page.evaluate(want => window.appMessages.filter(message => message.type === want).length, type);

test("Alerts fills the page: the levels, the saved choice after a reload, and this device's push", browserTest, async t => {
  const { page } = await open(t, { section: "notifications" });
  const levels = page.getByRole("region", { name: "Phone alerts" }).getByRole("radio");
  await levels.first().waitFor();
  assert.equal(await page.getByRole("menu").count(), 0, "no popup");
  const boxes = await Promise.all((await levels.all()).map(option => option.boundingBox()));
  assert.ok(boxes.every(box => box.height >= 44 && box.width >= 300), "wide 44 px choices: " + JSON.stringify(boxes));
  await Promise.all([page.waitForResponse(response => response.url().endsWith("/api/alerts") && response.ok()), page.getByRole("radio", { name: "Questions only" }).tap()]);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => [...document.querySelectorAll("[role=radio]")].some(node => node.getAttribute("aria-checked") === "true" && node.textContent.includes("Questions only")));
  await page.getByRole("region", { name: "This device" }).getByText(/^Browser push/).waitFor();
});

test("Account names the user and the server, and Sign out leaves for the sign-in page", browserTest, async t => {
  const { fixture, page } = await open(t, { section: "account", login: "octo-tester" });
  const account = page.getByRole("region", { name: "Account" });
  await account.getByText("Signed in as octo-tester").waitFor();
  await account.getByText(fixture.url).waitFor();
  assert.equal(await account.getByRole("button", { name: "Change server" }).count(), 0, "a browser has its address bar");
  await account.getByRole("button", { name: "Sign out" }).tap();
  await page.getByText(/Sign in with GitHub/).waitFor();
});

test("a browser with no sign-in has no Account group", browserTest, async t => {
  const { page } = await open(t);
  await page.locator('[data-settings-section="appearance"]').waitFor();
  assert.equal(await page.locator('[data-settings-section="account"]').count(), 0);
});

test("in the Android app Change server asks the app, and an app without it says how", browserTest, async t => {
  const { page } = await open(t, { section: "account", app: ["change-server"] });
  await page.getByRole("button", { name: "Change server" }).tap();
  assert.equal(await sent(page, "change-server"), 1);
  const older = await open(t, { section: "account", app: [] });
  await older.page.getByText("long-press the Temmo app icon").waitFor();
  assert.equal(await older.page.getByRole("button", { name: "Change server" }).count(), 0);
});

test("the app's push state shows in Settings, and a tapped notification opens its thread", browserTest, async t => {
  const { fixture, page } = await open(t, { section: "notifications", app: [], threads: true });
  await page.getByRole("region", { name: "This device" }).getByText(/^App push/).waitFor();
  assert.equal(await sent(page, "push-state"), 1, "one push connection for the whole page");
  const thread = fixture.threads[0].id;
  await page.evaluate(path => window.appSays({ type: "open", path }), "/#" + new URLSearchParams({ project: fixture.project, level: "thread", thread }));
  await page.waitForFunction(id => new URLSearchParams(location.hash.slice(1)).get("thread") === id, thread);
});
