// The Switch model control on a 390x844 phone: each live role member shows it, its targets are 44px tall and inside the screen,
// a refused switch shows the runner's reason, and a confirmed one posts the run, the member and the chosen harness:model.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { productionDistDir } from "../lib/ui-build-output.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));
// Without a production build phoneFixture fails in prepare() and leaves its fake bus open, so the run would hang.
const built = existsSync(join(WEB, productionDistDir(WEB), "BUILD_ID"));
const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1" || (!built && "no production build of web/: run npm run build first"), timeout: 60_000 };
const MODELS = { claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-6.2-sol"] };
const RUN = "switchrun01";
const PM = "claude#" + "a".repeat(16);
const ENGINEER = "codex#" + "b".repeat(16);

function seedRun(fixture) {
  const dir = join(fixture.stateDir, "runner", "pattern-runs", fixture.project);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, RUN + ".json"), JSON.stringify({
    id: RUN, pattern: "duo", task: "ship one thing", status: "running", active: "pm", startedAt: Date.now(),
    definition: {
      roles: [{ id: "pm", harness: "claude", model: "claude-haiku-5-5" }, { id: "engineer", harness: "codex", model: "gpt-6.2-sol" }],
      handoffs: [{ from: "pm", to: "engineer", on: "go" }, { from: "engineer", to: "done", on: "built" }],
    },
    sessions: { pm: PM, engineer: ENGINEER }, instances: { pm: [PM], engineer: [ENGINEER] },
    live: [{ role: "pm", index: 0 }, { role: "engineer", index: 0 }], handoffs: [], failovers: [],
  }));
}

test("Switch model on a phone: tap-sized, inside the screen, refusal shown, confirmed switch posted", browserTest, async (t) => {
  const fixture = await phoneFixture({ models: async () => MODELS });
  t.after(() => fixture.close());
  seedRun(fixture);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const posts = [];
  // The runner is not running here: the first switch is refused as the runner refuses a member mid-turn, the second goes through.
  await page.route("**/api/pattern", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    if (!body.switchRun) return route.continue();
    posts.push(body);
    if (posts.length === 1) return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: PM + " is mid-turn; switch it once its turn ends" }) });
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ status: "replaced", session: "claude#" + "c".repeat(16), label: "claude:claude-opus-5-5" }) });
  });
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=patterns&run=${RUN}`);
  const switches = page.getByRole("button", { name: "Switch model" });
  await switches.first().waitFor();
  assert.equal(await switches.count(), 2, "one Switch model control per live member");
  await page.getByText("pm runs claude:claude-haiku-5-5").waitFor();
  await page.getByText("engineer runs codex:gpt-6.2-sol").waitFor();

  const inside = async (locator, name) => {
    const box = await locator.boundingBox();
    assert.ok(box, name + " is rendered");
    assert.ok(box.height >= 44, `${name} is ${box.height}px tall; a phone tap target needs 44`);
    assert.ok(box.x >= 0 && box.x + box.width <= 390, `${name} stays inside the 390px screen`);
  };
  const picker = page.getByRole("combobox", { name: "Model for pm" });
  await inside(picker, "the pm model picker");
  await inside(switches.first(), "Switch model");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the run view does not scroll sideways");

  await picker.click();
  const options = page.getByRole("option");
  assert.deepEqual(await options.allInnerTexts(), ["claude:claude-opus-5-5", "codex:gpt-6.2-sol"], "the current model is left out");
  await options.filter({ hasText: "claude:claude-opus-5-5" }).click();
  await switches.first().click();
  await page.getByText("Switch pm to claude:claude-opus-5-5?").waitFor();
  const confirm = page.getByRole("button", { name: "Switch", exact: true });
  await inside(confirm, "Switch");
  await inside(page.getByRole("button", { name: "Keep", exact: true }), "Keep");
  await confirm.click();
  await page.getByRole("alert").filter({ hasText: "mid-turn" }).waitFor();

  await switches.first().click();
  await page.getByRole("button", { name: "Switch", exact: true }).click();
  const deadline = Date.now() + 10_000;
  while (posts.length < 2 && Date.now() < deadline) await page.waitForTimeout(50);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts.map(({ switchRun, switchMember, switchTo }) => ({ switchRun, switchMember, switchTo })),
    Array.from({ length: 2 }, () => ({ switchRun: RUN, switchMember: PM, switchTo: "claude:claude-opus-5-5" })));
});
