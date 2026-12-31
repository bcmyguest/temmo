/**
 * The demo story on the phone: one task goes to two agents, each builds it in its own sandbox and has it checked, the
 * operator tries both results, compares them, keeps one and asks it for the pull request. Selectors use roles, labels
 * and data attributes; a missing one stops the recording, so no beat is dropped unseen.
 */
import { ASK_PR, PR_URL, PROJECT, TASK, TYPO } from "./story.mjs";

const TYPE_MS = 45;
// A waiting stretch (start gap, checks, reviewer) plays this many times faster.
const WAIT_FAST = 12;
const SLOW = { timeout: 60_000 };

/** Opens the New thread screen, where the recording starts. */
export async function compose(page, url) {
  await page.goto(`${url}/#project=${PROJECT}&level=project`);
  await page.getByRole("button", { name: "New thread in " + PROJECT }).first().click();
  await page.getByRole("heading", { name: "New thread", exact: true }).waitFor();
  await page.getByRole("button", { name: "Add another agent" }).waitFor();
  await page.getByText("Factory running").filter({ visible: true }).first().waitFor();
}

export async function scenario({ page, rec, world }) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const attempt = (n, state = "") => page.locator(`[data-attempt="${n}"]${state}`);
  const back = page.getByRole("button", { name: /^Back/ }).filter({ visible: true }).first();

  rec.caption("One task, two agents", "Claude and Codex both get it");
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await rec.tap(prompt);
  await rec.fast(() => prompt.pressSequentially(TASK, { delay: TYPE_MS }), 4);
  await rec.wait(300);
  await rec.tap(button("Add another agent"));
  await page.getByText("each in its own sandbox and on its own branch").waitFor();
  await rec.wait(1100);
  await rec.tap(button("Start 2 agents"));

  await attempt(1).waitFor();
  rec.caption("Both build it", "Each in its own sandbox");
  await rec.fast(() => attempt(2, '[data-phase="working"][data-place="sandbox"]').waitFor(SLOW), WAIT_FAST);
  await rec.wait(1300);
  for (const n of [1, 2]) {
    await rec.fast(async () => { await world.finish(n); await attempt(n, '[data-phase="finished"]').waitFor(SLOW); }, WAIT_FAST);
    await rec.wait(1000);
  }

  // Opening the comparison starts the checks and the reviewer; the cards in the thread show the checks run.
  await rec.tap(button("Compare"));
  await page.locator('[data-row="checks"]').waitFor(SLOW);
  rec.caption("Both get the same checks", "Each in a new sandbox");
  await rec.wait(700);
  await rec.tap(back);
  await attempt(1).getByText("running the project's checks").waitFor(SLOW);
  await rec.wait(700);
  for (const n of [1, 2]) {
    await rec.fast(() => attempt(n).getByText("running the project's checks").waitFor({ ...SLOW, state: "detached" }), WAIT_FAST);
    await rec.wait(900);
  }
  const reviewed = world.review();

  for (const [n, name, found] of [[1, "Claude", "It still finds the recipe"], [2, "Codex", "It finds nothing"]]) {
    rec.caption(`Try ${name}'s version`, "Open what it built");
    await rec.wait(400);
    await rec.tap(button("Open the chat with " + name));
    await page.waitForURL(/level=session/);
    const card = button("Open preview");
    await card.waitFor(SLOW);
    await rec.wait(500);
    await rec.tap(card);
    const link = page.getByRole("link", { name: "Open preview" });
    await rec.fast(() => link.waitFor(SLOW), WAIT_FAST);
    await rec.wait(300);
    const opened = page.waitForEvent("popup");
    await rec.tap(link);
    const tab = await opened;
    const search = tab.getByRole("searchbox");
    await search.waitFor(SLOW);
    await rec.show(tab);
    rec.caption(`${name}'s version`, "Search with a typo: " + TYPO);
    await rec.wait(400);
    await rec.tap(search);
    await search.pressSequentially(TYPO, { delay: 110 });
    rec.caption(`${name}'s version`, found);
    await rec.wait(1700);
    await tab.close();
    await rec.show(page);
    await rec.tap(back);
    await attempt(n).waitFor(SLOW);
  }

  await reviewed;
  rec.caption("Compare them", "A blind reviewer suggests one");
  await rec.tap(button("Compare"));
  await page.getByRole("region", { name: "Suggestion" }).getByText("Suggested by a reviewer").waitFor(SLOW);
  for (const n of [1, 2]) await page.locator(`[data-row="checks"] [data-cell="${n}"]`).getByText("All passed").waitFor(SLOW);
  await rec.wait(4000);

  rec.caption("Keep Claude's", "It handles typos");
  await rec.tap(button("Keep Claude"));
  await button("Yes, keep Claude").waitFor();
  await rec.wait(700);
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
  await rec.wait(2200);
}
