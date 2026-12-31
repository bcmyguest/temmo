// Opens a project's own entries from one of its pages: More on the phone's Threads page, else the sidebar's project switcher.
import { settled } from "./settled.mjs";

export async function openProjectMenu(page, project) {
  if (page.viewportSize().width < 768) {
    // Next.js puts the first address back while the page starts, so the bar must be up before the link changes.
    await page.getByRole("navigation", { name: "Sections" }).waitFor();
    await page.goto(new URL("/#" + new URLSearchParams({ project, level: "threads" }), page.url()).href);
    await page.getByRole("button", { name: "More for " + project }).click();
  } else await page.getByRole("complementary", { name: "Projects and threads" }).getByRole("button", { name: new RegExp(`^${project}(,|$)`) }).click();
  await settled(page.getByRole("menuitem", { name: "Project info", exact: true }));
}
