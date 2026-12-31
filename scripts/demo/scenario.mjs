/**
 * The demo story on the phone: one task goes to two agents, each builds it in its own sandbox and has it checked, the
 * operator tries both results, compares them, keeps one and asks it for the pull request. Selectors use roles, labels
 * and data attributes; a missing one stops the recording, so no beat is dropped unseen.
 */
import { runNames } from "../../lib/run-names.ts";
import { ASK_PR, MODELS, PR_URL, PROJECT, TASK } from "./story.mjs";

// The names the app gives the two attempts once both have finished.
const [OPUS, QWEN] = runNames(["claude", "opencode"].map((harness) => ({ harness, model: MODELS[harness][0] }))).map(({ name }) => name);
const TYPE_MS = 28;
// How long a settled screen stays before the next tap, and one with something to read.
const HOLD_MS = 2500;
const READ_MS = 4000;
// How long each step of the two progress bars stays.
const STEP_MS = 900;
// Both maps play their own opening first; the film starts when each shows the whole city.
const MAP_OPENING_MS = 2000;
const SLOW = { timeout: 120_000 };

/** Opens the New thread screen, where the recording starts. */
export async function compose(page, url) {
  await page.goto(`${url}/#project=${PROJECT}&level=project`);
  await page.getByRole("button", { name: "New thread in " + PROJECT }).first().click();
  await page.getByRole("heading", { name: "New thread", exact: true }).waitFor();
  await page.getByRole("button", { name: "Add another agent" }).waitFor();
  await page.getByText("Factory running").filter({ visible: true }).first().waitFor();
}

/** Films one version's map: the whole city, a touch that moves the camera if one is given, then a tap that closes Lantern Bridge. */
async function filmMap(rec, tab, { drag, bridge }) {
  await rec.step(tab, drag ? 2000 : HOLD_MS);
  if (drag) {
    await rec.step(tab, 1200, { drag });
    await rec.step(tab, 200);
  }
  await rec.step(tab, READ_MS, { tap: await bridge() });
}

export async function scenario({ page, rec, world }) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const attempt = (n, state = "") => page.locator(`[data-attempt="${n}"]${state}`);
  const checked = (n) => page.locator(`[data-row="checks"] [data-cell="${n}"]`);
  const checking = (n) => attempt(n).getByText("running the project's checks");
  const link = page.getByRole("link", { name: "Open preview" });
  const back = () => page.getByRole("button", { name: /^Back/ }).filter({ visible: true }).first().click();
  // Both cards with their bars, as far down as the list goes.
  const bothBars = () => page.getByRole("region", { name: "Attempts" }).evaluate((node) => { node.scrollTop = node.scrollHeight; });

  /** Allows attempt n's preview from its chat, so its link shows. */
  const allowPreview = async (n, app) => {
    await button("Open the chat with " + app).click();
    // The thread shows both agents' cards until the chat replaces it.
    await attempt(n).waitFor({ state: "detached" });
    await button("Open preview").click(SLOW);
    await link.waitFor(SLOW);
  };
  const leavePreview = async (n) => {
    await page.getByRole("button", { name: /^Close preview of port/ }).click();
    await link.waitFor({ ...SLOW, state: "detached" });
    await back();
    await attempt(n).waitFor(SLOW);
  };
  const ready = async (tab) => { await tab.waitForLoadState(); await rec.skip(tab, MAP_OPENING_MS); };

  rec.caption("One task, two agents", "Opus 5.6, and Qwen4 on your own machine");
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await rec.wait(500);
  await rec.tap(prompt);
  await prompt.pressSequentially(TASK, { delay: TYPE_MS });
  await rec.wait(700);
  await rec.tap(button("Add another agent"));
  await page.getByText("each in its own sandbox and on its own branch").waitFor();
  await rec.wait(HOLD_MS);
  await rec.tap(page.getByRole("listitem", { name: "Agent 2" }).getByRole("button", { name: "OpenCode" }));
  await rec.wait(HOLD_MS);
  await rec.tap(page.getByText(MODELS.opencode[0]).filter({ visible: true }).first());
  await rec.wait(HOLD_MS);
  await rec.tap(button("Start 2 agents"));

  await rec.cut(async () => {
    for (const n of [1, 2]) await attempt(n, '[data-phase="working"][data-place="sandbox"]').waitFor(SLOW);
    await bothBars();
  });
  rec.caption("Build, then check", "Each in its own sandbox");
  await rec.wait(1500);
  for (const n of [1, 2]) {
    await rec.cut(async () => { await world.finish(n); await attempt(n, '[data-phase="finished"]').waitFor(SLOW); await bothBars(); });
    await rec.wait(STEP_MS);
  }
  // Opening the comparison starts the checks and the reviewer; the thread shows the checks too.
  await rec.cut(async () => {
    await button("Compare").click();
    await checked(1).waitFor(SLOW);
    await back();
    await checking(1).waitFor(SLOW);
    await bothBars();
  });
  await rec.wait(STEP_MS);
  for (const n of [1, 2]) {
    await rec.cut(async () => { await checking(n).waitFor({ ...SLOW, state: "detached" }); await bothBars(); });
    await rec.wait(n === 1 ? STEP_MS : HOLD_MS);
  }

  await rec.tap(button("Compare"));
  for (const n of [1, 2]) await checked(n).getByText("All passed").waitFor(SLOW);
  rec.caption("Both pass the same checks", "Now try what each one built");
  await rec.wait(READ_MS);

  await rec.cut(async () => {
    await back();
    for (const n of [1, 2]) await world.offerPreview(n);
    await allowPreview(1, OPUS);
  });
  rec.caption("Open Opus 5.6's version", "A live preview from its sandbox");
  await rec.wait(HOLD_MS);
  const opened = page.waitForEvent("popup");
  await rec.tap(link);
  const claude = await opened;
  await rec.unseen(() => ready(claude));
  rec.caption("Opus 5.6's version", "Close the bridge: up to 3 min later");
  await filmMap(rec, claude, {
    bridge: async () => { const { x, y, width, height } = await claude.getByRole("button", { name: "Close Lantern Bridge" }).boundingBox(); return { x: x + width / 2, y: y + height / 2 }; },
  });
  await claude.getByText("Lantern Bridge is closed. 7 vans take a new route.").waitFor();
  const delays = (await claude.locator("body").innerText()).match(/\d+(?= min later)/g).map(Number);
  if (Math.max(...delays) !== 3) throw new Error("The caption says up to 3 min later; the map says " + delays);

  let qwen;
  await rec.unseen(async () => {
    await claude.close();
    await leavePreview(1);
    await allowPreview(2, QWEN);
    const popup = page.waitForEvent("popup");
    await link.click();
    qwen = await popup;
    await ready(qwen);
  });
  const van3 = qwen.getByRole("button", { name: /Van 3/ });
  await van3.getByText("stop 1/4").waitFor();
  rec.caption("Qwen4's version", "Close the bridge: Van 3 skips a stop");
  await filmMap(rec, qwen, {
    drag: [[195, 560, 235, 480]],
    // The bridge is a shape on the canvas, so its place is a measured one; the check below fails if the tap misses.
    bridge: async () => ({ x: 236, y: 422 }),
  });
  await van3.getByText("stop 1/3").waitFor();

  await rec.cut(async () => {
    await qwen.close();
    await leavePreview(2);
    await world.review();
    await button("Compare").click();
    await page.getByRole("region", { name: "Suggestion" }).getByText("Suggested by a reviewer").waitFor(SLOW);
  });
  rec.caption("Compare them", "A blind reviewer suggests one");
  await rec.wait(READ_MS + 500);
  await rec.tap(button("Keep " + OPUS));
  await button("Yes, keep " + OPUS).waitFor();
  rec.caption("Keep Opus 5.6's", "It keeps every stop");
  await rec.wait(HOLD_MS);
  await rec.tap(button("Yes, keep " + OPUS));
  await page.getByText("You kept " + OPUS + ".").waitFor(SLOW);
  await rec.wait(HOLD_MS);
  await rec.tap(button("Open the chat with " + OPUS));

  const composer = page.getByLabel("Message", { exact: true });
  await composer.waitFor();
  rec.caption("Ask for the pull request", "The sandbox never holds your GitHub login");
  await rec.wait(HOLD_MS);
  await rec.tap(composer);
  await composer.pressSequentially(ASK_PR, { delay: 2 * TYPE_MS });
  await rec.wait(500);
  await rec.tap(page.getByRole("button", { name: /^Send · / }));
  await world.openPr(1);
  await page.getByText(PR_URL).last().waitFor(SLOW);
  await rec.wait(READ_MS);
}
