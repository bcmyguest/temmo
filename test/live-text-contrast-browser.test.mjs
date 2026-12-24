// The Working label beside a session and beside a team role: at least 4.5:1 in the light theme, the live color in the dark one.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { writeState } from "../lib/state.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";
import { contrast, onPage } from "./helpers/contrast.mjs";

const SHOTS = process.env.TEMMO_SCREENSHOTS || "";
const MIN = 4.5;
const RUN = "mxcontrastaaaaa";

/** A running team run whose one role is held by a live session. */
function teamRun(fixture, session) {
  const runs = join(fixture.stateDir, "runner", "pattern-runs", fixture.project);
  mkdirSync(runs, { recursive: true });
  writeState(join(runs, RUN + ".json"), {
    id: RUN, pattern: "duo", status: "running", task: "Plan the week", active: "pm", startedAt: Date.now() - 60_000,
    definition: { name: "duo", roles: [{ id: "pm", harness: "claude" }, { id: "engineer", harness: "claude" }], handoffs: [{ from: "pm", to: "engineer", on: "go" }] },
    sessions: { pm: session }, instances: { pm: [session] }, live: [{ role: "pm", index: 0 }], handoffs: [], failovers: [],
  });
}

test("a measurement finds its element again when the page replaces it first", { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<p style="color: rgb(0, 0, 0); background-color: rgb(255, 255, 255)">text</p>');
  const text = page.locator("p");
  let found = 0;
  const replacing = { evaluate: async measure => {
    const element = await text.elementHandle();
    if (found++ === 0) await page.evaluate(() => { const old = document.querySelector("p"); old.replaceWith(old.cloneNode(true)); });
    return element.evaluate(measure);
  } };
  assert.equal(await onPage(replacing, contrast), 21);
  assert.equal(found, 2);
});

for (const theme of ["light", "dark"]) {
  for (const width of [360, 1024]) {
    test(`${width} px, ${theme} theme: the Working label beside a session and a team role`, { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 60_000 }, async (t) => {
      const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
      t.after(() => fixture.close());
      const lead = fixture.threads[0].sessions[0];
      teamRun(fixture, lead);
      const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 780 } });
      await page.addInitScript(value => localStorage.setItem("theme", value), theme);
      const check = async (name, text) => {
        await text.waitFor();
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${width}-${theme}-${name}.png` });
        const ratio = await onPage(text, contrast);
        t.diagnostic(`${name} ${ratio.toFixed(2)}:1`);
        assert.ok(ratio >= MIN, `${name} ${ratio.toFixed(2)}:1`);
        if (theme === "light") return;
        const [shown, live] = await onPage(text, el => {
          if (!el.isConnected) return null;
          const probe = document.createElement("span");
          probe.style.color = "var(--live)";
          el.parentElement.append(probe);
          const colors = [getComputedStyle(el).color, getComputedStyle(probe).color];
          probe.remove();
          return colors;
        });
        assert.equal(shown, live);
      };
      await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "patterns", run: RUN }));
      await check("role", page.locator(`span[title="${lead}"] [data-state="working"]`).first());
      if (width < 768) {
        await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "threads" }));
        await page.getByRole("button", { name: /^Show sessions/ }).first().click();
      }
      await check("session", page.locator('[data-session] [data-state="working"]').locator("visible=true").first());
    });
  }
}
