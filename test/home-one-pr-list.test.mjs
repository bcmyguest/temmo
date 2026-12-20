// Home used to render the same PRs twice: the older Land panel (branch, checks, diffstat) and PrFlow, which shows all of
// that plus the linked task, the approval state, the diff and Merge now. Two lists meant two fetches and the same PR
// appearing twice on the phone. Both load their rows from an API after mount, so a static render cannot see the rows;
// this pins the mount sites instead, which is what decided the duplication.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../web/app/chat-console.jsx", import.meta.url), "utf8");

test("Home mounts one PR list, and it is the one with the actions", () => {
  const mounts = (name) => (source.match(new RegExp(`<${name}\\s*/>`, "g")) || []).length;
  assert.equal(mounts("PrFlow"), 2, "PrFlow mounts on Home's overview and on the PRs level");
  assert.equal(mounts("Land"), 0, "the duplicate Land panel is gone");
  assert.equal(source.includes("Land } from \"./land-panel\""), false, "and so is its import");
});

test("Home lists the agents above the PRs", () => {
  // A phone opens Home to see who is working; PR cards above the fleet pushed that list below the fold.
  assert.ok(source.indexOf("<SessionList") < source.indexOf("<PrFlow/>"), "the agent list comes before the PR list");
});
