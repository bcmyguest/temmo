/**
 * The demo story on the phone: one task goes to two agents, each works in its own sandbox, the operator compares the
 * two results, keeps one and asks it for the pull request. Selectors use roles, labels and data attributes; a missing
 * one stops the recording, so no beat is dropped unseen.
 */
import { ASK_PR, PR_URL, PROJECT, TASK } from "./story.mjs";

const TYPE_MS = 45;
// A waiting stretch (start gap, checks, reviewer) plays this many times faster.
const WAIT_FAST = 12;
const READ_MS = 1500;
const SLOW = { timeout: 60_000 };

/** Opens the New thread screen, where the recording starts. */
export async function compose(page, url) {
  await page.goto(`${url}/#project=${PROJECT}&level=project`);
  await page.getByRole("button", { name: "New thread in " + PROJECT }).first().click();
  await page.getByRole("heading", { name: "New thread", exact: true }).waitFor();
  await page.getByRole("button", { name: "Add another agent" }).waitFor();
}

export async function scenario({ page, rec, world }) {
  const button = (name) => page.getByRole("button", { name, exact: true });

  rec.caption("One task, two agents", "Each gets its own sandbox");
  await rec.wait(500);
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.click();
  await rec.fast(() => prompt.pressSequentially(TASK, { delay: TYPE_MS }), 2);
  await rec.wait(700);
  await button("Add another agent").click();
  await page.getByText("each in its own sandbox and on its own branch").waitFor();
  await rec.wait(READ_MS + 1500);
  await button("Start 2 agents").click();

  const attempt = (n, state) => page.locator(`[data-attempt="${n}"]${state}`);
  await attempt(1, "").waitFor();
  rec.caption("Both build it at once", "Sandboxed on your own machine");
  await rec.fast(() => attempt(2, '[data-phase="working"][data-place="sandbox"]').waitFor(SLOW), WAIT_FAST);
  await rec.wait(READ_MS + 1000);
  await rec.fast(async () => {
    await world.finish(1);
    await world.finish(2);
    await button("Compare").waitFor(SLOW);
  }, WAIT_FAST);
  await rec.wait(READ_MS);
  await button("Compare").click();

  rec.caption("Compare the results", "Same checks, and a blind review");
  const suggestion = page.getByRole("region", { name: "Suggestion" });
  await suggestion.waitFor();
  await rec.wait(600);
  await rec.fast(async () => {
    await world.review();
    await suggestion.getByText("Suggested by a reviewer").waitFor(SLOW);
    for (const n of [1, 2]) await page.locator(`[data-row="checks"] [data-cell="${n}"]`).getByText("All passed").waitFor(SLOW);
  }, WAIT_FAST);
  await rec.wait(READ_MS + 3500);

  rec.caption("Keep one", "The other's work stays saved");
  await button("Keep Claude").click();
  await rec.wait(READ_MS + 500);
  await button("Yes, keep Claude").click();
  await page.getByText("You kept Claude.").waitFor(SLOW);
  await rec.wait(READ_MS);
  await button("Open the chat with Claude").click();

  rec.caption("Get the pull request", "The sandbox never holds your GitHub login");
  const composer = page.getByLabel("Message", { exact: true });
  await composer.waitFor();
  await rec.wait(700);
  await composer.click();
  await rec.fast(() => composer.pressSequentially(ASK_PR, { delay: TYPE_MS }), 2);
  await rec.wait(300);
  await page.getByRole("button", { name: /^Send · / }).click();
  await rec.fast(() => world.openPr(1), 2);
  await page.getByText(PR_URL).last().waitFor(SLOW);
  await rec.wait(READ_MS + 1500);
}
