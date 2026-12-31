// The operator tells the runs of a comparison apart by name, on every screen that names one, whichever agents were picked.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { appendTurnUsage, turnRecords } from "../lib/turn-usage.ts";
import { compareWorld, SIZES } from "./helpers/compare-world.mjs";
import { until } from "./helpers/runner-ctx.mjs";

const skip = !process.env.TEMMO_BROWSER_TEST;
const TASK = "Make the search box answer in under 100 ms.";
const OPUS = "claude-opus-5-6";
const SONNET = "claude-sonnet-5";
const LONG = ["zen/qwen4-coder-480b-a35b-instruct-fp8", "zen/qwen4-coder-480b-a35b-instruct-fp4", "zen/deepseek-v5.1-terminus-exacto-20261130"];

/** Starts one agent per entry of `models` through the page's own API and waits for their cards. */
async function start(world, agents) {
  const { page, fixture } = world;
  await world.compose();
  const answer = await page.evaluate(async ([project, prompt, picked]) => {
    const reply = await fetch("/api/compare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "start", project, prompt, base: "main", agents: picked }) });
    return { status: reply.status, body: await reply.json() };
  }, [fixture.project, TASK, agents]);
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=thread&thread=${answer.body.comparison.thread}`);
  await until(() => world.starts.length === agents.length);
  await page.locator(`[data-attempt="${agents.length}"][data-phase="working"]`).waitFor();
}

function finishAll({ starts, work, finish }) {
  for (const { attempt: { n } } of [...starts]) {
    work(n, { "search.js": Array.from({ length: n * 3 }, (_line, index) => `export const step${index} = ${n};\n`).join("") });
    finish(n);
  }
}

const words = async (list) => (await list.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());

/** Names every button that is cut, leaves its box or is under 44 px high on a phone. */
const cramped = (page) => page.evaluate(() => [...document.querySelectorAll("[data-keep], [role=alertdialog] button, footer button, fieldset label, [data-attempt] button")].flatMap((node) => {
  const box = node.getBoundingClientRect();
  if (!box.width) return [];
  const bad = node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1 || box.right > innerWidth || box.left < 0 || (innerWidth < 640 && box.height < 44);
  return bad ? [`${node.textContent} ${Math.round(box.width)}x${Math.round(box.height)}`] : [];
}));

async function comfortable(world) {
  assert.equal(await world.overflow(), false);
  assert.deepEqual(await cramped(world.page), []);
  // The composer stands above the bottom navigation, never on it.
  if (world.page.viewportSize().width >= 640) return;
  const [composer, nav] = await Promise.all([world.page.locator("#composer"), world.page.getByRole("button", { name: "Settings", exact: true })].map(async (part) => (await part.isVisible() ? part.boundingBox() : null)));
  if (composer && nav) assert.ok(composer.y + composer.height <= nav.y - 40, `composer ends at ${composer.y + composer.height}, navigation starts at ${nav.y}`);
}

const CASES = [
  { name: "two-models", agents: [{ harness: "claude", model: OPUS }, { harness: "claude", model: SONNET }], names: ["Opus 5.6", "Sonnet 5"] },
  { name: "identical", agents: [{ harness: "claude", model: OPUS }, { harness: "claude", model: OPUS }], names: ["Opus 5.6, run 1", "Opus 5.6, run 2"] },
  { name: "three-long", agents: LONG.map((model) => ({ harness: "codex", model })), names: ["qwen4-coder-480b-a35b-instruct-fp8", "qwen4-coder-480b-a35b-instruct-fp4", "deepseek-v5.1-terminus-exacto-20261130"] },
];

for (const [size, context] of SIZES) for (const { name, agents, names } of CASES) {
  test(`${name}: each run has its own name on every screen, ${size}`, { skip, timeout: 120_000 }, async (t) => {
    const world = await compareWorld(t, context, { extra: { models: async () => ({ claude: [OPUS, SONNET], codex: LONG }) } });
    const { page, shot } = world;
    await start(world, agents);
    for (const [index, own] of names.entries()) {
      assert.ok((await page.locator(`[data-attempt="${index + 1}"]`).innerText()).includes(own));
      await page.getByRole("radio", { name: own, exact: true }).waitFor({ state: "attached" });
    }
    await comfortable(world);
    await shot(`${name}-thread-${size}`);

    finishAll(world);
    await page.getByRole("button", { name: "Compare", exact: true }).click();
    const keeps = page.locator("[data-keep]");
    await keeps.nth(agents.length - 1).waitFor();
    assert.deepEqual(await keeps.evaluateAll((list) => list.map((node) => node.getAttribute("aria-label"))), names.map((own) => "Keep " + own));
    assert.equal(new Set(await words(keeps)).size, agents.length);
    assert.equal(new Set(await words(page.locator("th[data-column]"))).size, agents.length);
    await comfortable(world);
    await shot(`${name}-compare-${size}`);

    await page.getByRole("button", { name: "Send a follow-up" }).click();
    await page.locator("fieldset label").filter({ hasNotText: "All" }).nth(1).click();
    await page.getByText(`To ${names[1]} only`).first().waitFor();
    await comfortable(world);
    await shot(`${name}-follow-up-${size}`);
    await page.getByRole("button", { name: "Close", exact: true }).click();

    await page.getByRole("button", { name: "Keep " + names[1], exact: true }).click();
    await page.getByRole("heading", { name: `Keep ${names[1]}?` }).waitFor();
    await comfortable(world);
    await shot(`${name}-keep-${size}`);
    assert.deepEqual(world.problems, []);
  });
}

test("a run without a picked model takes its session's once all have stopped, and keeps it", { skip, timeout: 120_000 }, async (t) => {
  // The thread's agent strip lists registered sessions, so the first run gets a session id the registry accepts.
  const id = randomUUID();
  const label = sessionLabel(id);
  const address = "claude#" + label;
  const world = await compareWorld(t, SIZES[1][1], { onStart: ({ attempt }) => (attempt.n === 1 ? { address, label, session: label } : {}) });
  const { page, fixture } = world;
  await start(world, [{ harness: "claude" }, { harness: "codex", model: "gpt-5" }]);
  await recordSession({ ...world.cfg(), peer: "claude", session: label }, { id, cwd: world.cfg().stateDir, harness: "claude", event: "owned", proc: { pid: process.pid, start: processStart(process.pid) }, managed: true });
  fixture.threads[0].sessions[0] = address;
  const first = page.locator('[data-attempt="1"]');
  const chip = page.locator(`[data-thread-agent="${address}"]`);
  assert.match(await first.innerText(), /Claude default model/);
  await chip.filter({ hasText: "Claude default model" }).waitFor();
  appendTurnUsage(join(world.cfg().stateDir, world.cfg().project, "turn-usage.jsonl"), turnRecords([], { harness: "claude", model: OPUS, ts: 1, run: null, node: null, pr: null, address }));
  finishAll(world);
  await first.getByRole("button", { name: "Open the chat with Opus 5.6" }).waitFor();
  await chip.filter({ hasText: "Opus 5.6" }).waitFor();
  await page.locator('[data-attempt="2"]').getByRole("button", { name: "Open the chat with gpt-5", exact: true }).waitFor();
  assert.deepEqual(world.problems, []);
});
