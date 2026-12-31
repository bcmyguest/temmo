// Try it with two real previews: the second closed the first, the tab still shows both, and a switch swaps the one that runs.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { broadcastTopic, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { compareWorld, SIZES } from "./helpers/compare-world.mjs";
import { sessionProcess } from "./helpers/preview-session.mjs";

const browserTest = { skip: process.env.TEMMO_BROWSER_TEST !== "1", timeout: 180_000 };
const NATIVE = { claude: ["CLAUDE_CODE_SESSION_ID", "try-native-claude"], codex: ["CODEX_THREAD_ID", "try-native-codex"] };
const AGENTS = [["claude", "Opus", 1], ["codex", "Codex default model", 2]];
// A session's label is the hash of its native id, which the preview's port check goes by.
const labelOf = harness => sessionLabel(NATIVE[harness][1]);
const addressOf = harness => harness + "#" + labelOf(harness);

/** Two finished agents that each offered a page the operator opened, Opus first. */
async function tried(t, context) {
  const world = await compareWorld(t, context, { extra: { previewAddress: () => "127.0.0.1" }, onStart: ({ harness }) => ({ nativeId: NATIVE[harness][1], place: "host", label: labelOf(harness), session: labelOf(harness), address: addressOf(harness) }) });
  const { fixture, page } = world;
  writeFileSync(join(dirname(fixture.stateDir), ".config", "temmo", "defaults.json"), JSON.stringify({ previews: true }));
  await world.begin("Make search fast");
  fixture.threads[0].sessions = AGENTS.map(([harness]) => addressOf(harness));
  for (const n of [1, 2]) { world.work(n, { [`src/${n}.ts`]: "one\n" }); world.finish(n); }
  const ports = {};
  for (const [harness, name, n] of AGENTS) {
    const [variable, native] = NATIVE[harness];
    const label = labelOf(harness);
    // The runner's own record of the session, which holds the runner's process: here the test's.
    await recordSession({ ...world.cfg(), peer: harness, peers: [harness], session: label }, { id: native, cwd: process.cwd(), harness, event: "owned", proc: { pid: process.pid, start: processStart(process.pid) } });
    ports[name] = await sessionProcess(t, { label: { [variable]: native }, detached: true });
    const id = `${n}`.repeat(12);
    fixture.inject(broadcastTopic(fixture.project), JSON.stringify({ v: 1, kind: "approval", from: harness, session: label, harness, id, tool: "open_preview", summary: "x", port: ports[name].port, reason: "The search page", expiresAt: Date.now() + 120_000 }));
    const link = page.locator(`[data-preview="${id}"]`).getByRole("link", { name: "Open preview" });
    // The card's own press is previews-browser's test; here the operator's answer goes straight to its route.
    const allow = () => page.evaluate(async body => { const answer = await fetch("/api/approve", { method: "POST", headers: { "content-type": "application/json" }, body }); return [answer.status, await answer.text()]; }, JSON.stringify({ project: fixture.project, id, decision: "allow" }));
    await page.getByRole("button", { name: "Open preview" }).first().waitFor();
    const [status, text] = await allow();
    assert.equal(status, 201, text);
    assert.doesNotMatch(text, /Refused/);
    await link.waitFor();
  }
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("tab", { name: "Try it" }).click();
  return { ...world, ports };
}

/** The port of the dev server the page's Open link leads to. */
async function served(page, name) {
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Open " + name }).click();
  const preview = await popup;
  await preview.waitForURL(url => url.pathname === "/" && url.port !== new URL(page.url()).port);
  const text = await preview.locator("body").innerText();
  await preview.close();
  return text;
}

for (const [size, context] of SIZES) test("one preview runs and a switch swaps it at " + size, browserTest, async (t) => {
  const { page, ports, ...world } = await tried(t, context);
  const to = name => page.getByRole("button", { name: "Switch to " + name });
  assert.match(await served(page, "Codex default model"), new RegExp(`localhost:${ports["Codex default model"].port}`));
  await to("Opus").waitFor();
  await world.shot("try-" + size);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/api/preview/*", async route => { if (route.request().method() === "POST") await held; await route.continue(); });
  await to("Opus").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Switching to Opus" }).waitFor({ timeout: 1_000 });
  assert.equal(await page.getByRole("link", { name: "Open Codex default model" }).count(), 0, "the page answers the press before the server does");
  await world.shot("try-switching-" + size);
  release();
  await page.getByRole("link", { name: "Open Opus" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open Opus");
  await to("Codex default model").waitFor();
  assert.match(await served(page, "Opus"), new RegExp(`localhost:${ports.Opus.port}`));
  assert.equal(await world.overflow(), false);
  assert.deepEqual(world.problems, []);
});

test("a switch that fails puts the running one back and says why", browserTest, async (t) => {
  const { page, ports, ...world } = await tried(t, SIZES[0][1]);
  ports.Opus.stop();
  await page.getByRole("button", { name: "Switch to Opus" }).click();
  await page.getByRole("alert").getByText(/^Not switched: Nothing listens on/).waitFor();
  assert.equal(await page.getByRole("link", { name: "Open Codex default model" }).isVisible(), true);
  assert.equal(await page.getByRole("button", { name: "Switch to Opus" }).isEnabled(), true);
  await world.shot("try-refused-360-dark");
  assert.equal(await world.overflow(), false);
});
