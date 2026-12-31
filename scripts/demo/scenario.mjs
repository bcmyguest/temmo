/**
 * The demo story on the phone: one task goes to two agents, each builds it in its own sandbox and has it checked, the
 * operator tries both results, compares them, keeps one and asks it for the pull request. Selectors use roles, labels
 * and data attributes; a missing one stops the recording, so no beat is dropped unseen.
 */
import { ASK_PR, MODELS, PR_URL, PROJECT, TASK } from "./story.mjs";

const TYPE_MS = 45;
// A waiting stretch (start gap, checks, reviewer) plays this many times faster.
const WAIT_FAST = 12;
// Both maps play their own opening first; the film starts when each shows the whole city.
const MAP_OPENING_MS = 2500;
const SLOW = { timeout: 60_000 };

/** Opens the New thread screen, where the recording starts. */
export async function compose(page, url) {
  await page.goto(`${url}/#project=${PROJECT}&level=project`);
  await page.getByRole("button", { name: "New thread in " + PROJECT }).first().click();
  await page.getByRole("heading", { name: "New thread", exact: true }).waitFor();
  await page.getByRole("button", { name: "Add another agent" }).waitFor();
  await page.getByText("Factory running").filter({ visible: true }).first().waitFor();
}

/** Films one version's map: the whole city, a touch that brings the camera down to the buildings, then a tap that closes Lantern Bridge. */
async function filmMap(rec, tab, { drag, bridge, closed }) {
  await rec.step(tab, 700);
  await rec.step(tab, 1200, { drag });
  await rec.step(tab, 200);
  await rec.step(tab, 200, { tap: await bridge(tab) });
  closed();
  await rec.step(tab, 2600);
}

export async function scenario({ page, rec, world }) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const attempt = (n, state = "") => page.locator(`[data-attempt="${n}"]${state}`);
  const back = page.getByRole("button", { name: /^Back/ }).filter({ visible: true }).first();

  /** Opens attempt n's running version from its chat, films it with watch, and returns to the thread. */
  const tryIt = async (n, app, title, watch) => {
    rec.caption(title, "Open what it built");
    const link = page.getByRole("link", { name: "Open preview" });
    const open = async () => {
      await rec.tap(button("Open the chat with " + app));
      // The thread shows both agents' cards until the chat replaces it.
      await attempt(n).waitFor({ state: "detached" });
      const card = button("Open preview");
      await card.waitFor(SLOW);
      // The card alone, without its Skip button, above the message box.
      await card.evaluate((node) => { for (let box = node.parentElement; box; box = box.parentElement) if (box.scrollTop > 0) { box.scrollTop -= 70; break; } });
      await rec.wait(700);
      await rec.tap(card);
      await rec.fast(() => link.waitFor(SLOW), WAIT_FAST);
      await rec.wait(500);
      const opened = page.waitForEvent("popup");
      await rec.tap(link);
      return opened;
    };
    // The second version opens the same way, so it plays faster.
    const tab = await rec.fast(open, n === 1 ? 1.4 : 2);
    await rec.unseen(async () => { await tab.waitForLoadState(); await rec.skip(tab, MAP_OPENING_MS); });
    await watch(tab);
    await tab.close();
    await rec.show(page);
    await rec.fast(async () => {
      await rec.tap(page.getByRole("button", { name: /^Close preview of port/ }));
      await link.waitFor({ ...SLOW, state: "detached" });
      await rec.tap(back);
      await attempt(n).waitFor(SLOW);
    }, 3);
  };
  const tryClaude = () => tryIt(1, "Claude", "Try Claude's version", async (tab) => {
    rec.caption("Claude's version", "Every van, route and arrival time");
    await filmMap(rec, tab, {
      drag: [[165, 300, 85, 322], [225, 312, 315, 268]],
      bridge: async () => { const { x, y, width, height } = await tab.getByRole("button", { name: "Close Lantern Bridge" }).boundingBox(); return { x: x + width / 2, y: y + height / 2 }; },
      closed: () => rec.caption("Claude's version", "Bridge closed: up to 3 min later"),
    });
    await tab.getByText("Lantern Bridge is closed. 7 vans take a new route.").waitFor();
  });
  const tryQwen = () => tryIt(2, "OpenCode", "Try Qwen4's version", async (tab) => {
    rec.caption("Qwen4's version", "Every van, route and arrival time");
    await filmMap(rec, tab, {
      drag: [[195, 560, 235, 480]],
      // The bridge is a shape on the canvas, so its place is a measured one; the check below fails if the tap misses.
      bridge: async () => ({ x: 236, y: 422 }),
      closed: () => rec.caption("Qwen4's version", "Bridge closed: Van 3 skips a stop"),
    });
    await tab.getByText("Bridge closed").waitFor();
    await tab.getByText("stop 1/3").first().waitFor();
  });

  rec.caption("One task, two agents", "Claude, and Qwen4 on your own machine");
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await rec.tap(prompt);
  await rec.fast(() => prompt.pressSequentially(TASK, { delay: TYPE_MS }), 6);
  await rec.wait(300);
  await rec.tap(button("Add another agent"));
  await page.getByText("each in its own sandbox and on its own branch").waitFor();
  await rec.wait(300);
  await rec.tap(page.getByRole("listitem", { name: "Agent 2" }).getByRole("button", { name: "OpenCode" }));
  await rec.wait(300);
  await rec.tap(page.getByText(MODELS.opencode[0]).filter({ visible: true }).first());
  await rec.wait(800);
  await rec.tap(button("Start 2 agents"));

  await rec.fast(() => attempt(1).waitFor(SLOW), WAIT_FAST);
  rec.caption("Both build it", "Each in its own sandbox");
  await rec.fast(() => attempt(2, '[data-phase="working"][data-place="sandbox"]').waitFor(SLOW), WAIT_FAST);
  await rec.wait(1000);
  for (const n of [1, 2]) {
    await rec.fast(async () => { await world.finish(n); await attempt(n, '[data-phase="finished"]').waitFor(SLOW); }, WAIT_FAST);
    await rec.wait(800);
  }

  // Opening the comparison starts the checks and the reviewer.
  await rec.tap(button("Compare"));
  rec.caption("Both get the same checks", "Each in a new sandbox");
  const checked = (n) => page.locator(`[data-row="checks"] [data-cell="${n}"]`);
  await checked(1).waitFor(SLOW);
  await checked(1).evaluate((cell) => cell.scrollIntoView({ block: "center" }));
  for (const n of [1, 2]) {
    await rec.wait(400);
    await rec.fast(() => checked(n).getByText("All passed").waitFor(SLOW), WAIT_FAST);
  }
  await rec.wait(1000);
  await rec.tap(back);
  const reviewed = world.review();

  await tryClaude();
  await tryQwen();
  await reviewed;
  rec.caption("Compare them", "A blind reviewer suggests one");
  await rec.tap(button("Compare"));
  await page.getByRole("region", { name: "Suggestion" }).getByText("Suggested by a reviewer").waitFor(SLOW);
  for (const n of [1, 2]) await page.locator(`[data-row="checks"] [data-cell="${n}"]`).getByText("All passed").waitFor(SLOW);
  await rec.wait(4000);

  rec.caption("Keep Claude's", "It keeps every stop");
  await rec.tap(button("Keep Claude"));
  await button("Yes, keep Claude").waitFor();
  await rec.wait(500);
  await rec.tap(button("Yes, keep Claude"));
  await page.getByText("You kept Claude.").waitFor(SLOW);
  await rec.wait(300);
  await rec.tap(button("Open the chat with Claude"));

  rec.caption("Ask for the pull request", "The sandbox never holds your GitHub login");
  const composer = page.getByLabel("Message", { exact: true });
  await composer.waitFor();
  await rec.tap(composer);
  await rec.fast(() => composer.pressSequentially(ASK_PR, { delay: TYPE_MS }), 3);
  await rec.tap(page.getByRole("button", { name: /^Send · / }));
  await rec.fast(() => world.openPr(1), 3);
  await page.getByText(PR_URL).last().waitFor(SLOW);
  await rec.wait(2000);
}
