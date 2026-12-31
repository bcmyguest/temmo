// Where the new thread box puts its start buttons: the last row's right end on a phone, the pills' row from 640 px (docs/phone-ui.md "Start a session from the phone").
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWorld, DARK_PHONE } from "./helpers/compare-world.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 120_000 };
const LONG = "claude-opus-5-6-with-a-very-long-model-name";
const ADD = "Add another agent";
// The box's padding and its rows' own.
const INSET = 10;

test("send ends the last row of the new thread box on a phone", browserTest, async (t) => {
  const world = await compareWorld(t, DARK_PHONE, { extra: { models: async () => ({ claude: [LONG, "opus"], codex: ["gpt-5"] }) } });
  const { page } = world;
  await world.compose();
  await page.getByRole("textbox", { name: "Prompt" }).fill("Make search fast");
  await page.getByRole("button", { name: /^Model: / }).click();
  await page.getByRole("option", { name: new RegExp(LONG) }).first().click();
  await page.getByRole("listbox", { name: "Models" }).waitFor({ state: "hidden" });
  const send = page.getByRole("button", { name: /^Start (session|\d agents)$/ });
  const edges = async () => {
    const box = await page.getByRole("region", { name: "New session" }).locator("> div").first().boundingBox();
    const button = await send.boundingBox();
    assert.ok(Math.abs(box.x + box.width - INSET - (button.x + button.width)) <= 1, `send ends at ${button.x + button.width}, the box at ${box.x + box.width}`);
    assert.ok(Math.abs(box.y + box.height - (button.y + button.height)) <= INSET, "send is on the box's last row");
    assert.ok(button.width >= 44 && button.height >= 44, "send is a 44 px target");
    return button.y + button.height / 2;
  };
  const middle = async name => { const box = await page.getByRole("button", { name }).boundingBox(); return box.y + box.height / 2; };
  await world.shot("start-390-dark");
  assert.ok(Math.abs(await edges() - await middle(ADD)) <= 1, "send shares a line with Add another agent");
  assert.ok(Math.abs(await edges() - await middle("Start and add another")) <= 1);

  await page.getByRole("button", { name: ADD }).focus();
  for (const name of ["Start and add another", "Start session"]) {
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), name);
  }

  await page.getByRole("button", { name: ADD }).click();
  assert.ok(Math.abs(await edges() - await middle(ADD)) <= 1, "two agents");
  await page.getByRole("button", { name: ADD }).click();
  await edges();
  assert.equal(await send.count(), 1);
  assert.equal(await world.overflow(), false);
  assert.deepEqual(world.problems, []);
});
