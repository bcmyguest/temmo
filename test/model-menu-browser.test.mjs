// New session's model menu in a browser: it opens on the current pick, keeps the keyboard position in view, and a pick
// leads the menu after a reload. Screenshots go to TEMMO_SHOTS_DIR.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const SHOTS = process.env.TEMMO_SHOTS_DIR || "";
const VIEWS = [["360", 360, 740, true], ["1024", 1024, 768, false]];
const CODEX = Array.from({ length: 80 }, (_, i) => "gpt-model-" + String(i).padStart(2, "0"));

// Whether a row lies wholly inside the scrolled list.
const inList = row => { const at = row.getBoundingClientRect(), list = row.closest('[role="listbox"]').getBoundingClientRect(); return at.top >= list.top - 1 && at.bottom <= list.bottom + 1; };

test("the model menu opens on the current model and leads with the last pick after a reload", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 240_000 }, async (t) => {
  const fixture = await phoneFixture({ peers: "claude,codex", models: async () => ({ claude: ["claude-opus-5-5", "claude-haiku-5-5"], codex: CODEX }) });
  t.after(() => fixture.close());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const [name, width, height, phone] of VIEWS) for (const scheme of ["light", "dark"]) {
    const page = await (await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: scheme })).newPage();
    await page.addInitScript(theme => localStorage.setItem("theme", theme), scheme);
    await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
    const pill = page.getByRole("button", { name: /^Model: / });
    const list = page.getByRole("listbox", { name: "Models" });
    const row = model => list.getByRole("option", { name: model, exact: true });
    const openMenu = async () => {
      await page.getByRole("button", { name: "New thread" }).filter({ visible: true }).first().click();
      await pill.click();
      await row("gpt-model-70").waitFor();
    };
    await openMenu();
    await row("gpt-model-70").click();
    await list.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Model: gpt-model-70" }).click();
    await row("gpt-model-70").waitFor();
    assert.equal(await list.getByRole("option").first().textContent(), "gpt-model-70", "the pick leads the menu");

    // The keyboard starts on the current model and stays in view past the fold.
    for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowDown");
    const active = page.locator("#" + await page.getByLabel("Search models").getAttribute("aria-activedescendant"));
    assert.equal(await active.textContent(), "gpt-model-19");
    assert.equal(await active.evaluate(inList), true, "the keyboard position is in view");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Model: gpt-model-19" }).waitFor();

    // After a reload the composer opens on the last pick, and both picks lead the menu.
    await page.reload();
    await openMenu();
    await page.getByRole("button", { name: "Model: gpt-model-19" }).waitFor();
    assert.deepEqual((await list.getByRole("option").allTextContents()).slice(0, 3), ["gpt-model-19", "gpt-model-70", "gpt-model-00"]);
    if (phone) assert.ok(await row("gpt-model-19").evaluate(option => option.offsetHeight) >= 44);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/models-${name}-${scheme}.png`, animations: "disabled" });
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "detached" });
    const label = page.getByRole("button", { name: "Model: gpt-model-19" }).getByText("gpt-model-19");
    assert.equal(await label.evaluate(text => text.scrollWidth <= text.clientWidth), true, "the pill names the whole model");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/model-pill-${name}-${scheme}.png`, animations: "disabled" });
    await page.context().close();
  }
});
