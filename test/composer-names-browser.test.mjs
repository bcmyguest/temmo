// The "/" list, the Actions menu and History name a harness by its product name; a support tag is not in the operator's color.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const color = el => getComputedStyle(el).color;

/** The color a token paints as text on this page; runs in the page. */
function tokenColor(token) {
  const probe = document.createElement("span");
  document.body.append(probe);
  probe.style.color = `var(--${token})`;
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}

for (const [width, theme] of [[360, "light"], [1024, "dark"]]) {
  test(`${width} px, ${theme}: both command menus say what Grok lacks, and tags are muted`, {
    skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000,
  }, async (t) => {
    const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
    t.after(() => fixture.close());
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    await page.addInitScript(value => localStorage.setItem("theme", value), theme);
    const sessionOf = harness => fixture.threads.flatMap(thread => thread.sessions).find(id => id.startsWith(harness + "#"));
    const open = (visit, harness) => page.goto(`${fixture.url}/?${visit}#` + new URLSearchParams({ project: fixture.project, level: "session", harness, session: sessionOf(harness) }));
    const grok = sessionOf("cursor");
    await open("grok", "cursor");
    const muted = await page.evaluate(tokenColor, "muted-foreground");
    const shot = name => SHOTS && page.screenshot({ path: `${SHOTS}/${width}-${theme}-${name}.png` });
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, "no sideways scroll");

    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("/");
    const list = page.getByRole("listbox", { name: "Session commands" });
    await list.waitFor();
    const clear = list.getByRole("option", { name: /^\/clear/ });
    assert.ok(await clear.getByText("Not available for Grok", { exact: true }).isVisible());
    assert.equal(await list.getByText(/cursor$|^unsupported$/).count(), 0);
    await fits();
    await shot("slash");

    await message.fill("");
    await page.getByRole("button", { name: /^Actions/ }).click();
    const menu = page.getByRole("menu");
    assert.ok(await menu.getByText("Not available for Grok", { exact: true }).waitFor().then(() => true));
    await fits();
    await shot("actions");

    await open("codex", "codex");
    await message.fill("/");
    assert.equal(await list.getByText("partial", { exact: true }).first().evaluate(color), muted);
    await message.fill("");
    await page.getByRole("button", { name: /^Actions/ }).click();
    assert.equal(await menu.getByText("partial", { exact: true }).first().evaluate(color), muted);
    await shot("tags");

    await page.goto(fixture.url + "/?history#" + new URLSearchParams({ project: fixture.project, level: "compactions" }));
    const card = page.locator(`[data-compaction-agent="${grok}"]`);
    await card.getByText("Grok", { exact: true }).waitFor();
    assert.equal(await card.getByText("cursor", { exact: true }).count(), 0);
    await shot("history");
  });
}
