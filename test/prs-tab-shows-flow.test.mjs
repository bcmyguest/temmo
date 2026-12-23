// The PRs tab set the Pull requests title, then still rendered the project chat: PrFlow for that level sat
// inside the Home/Sessions gate (`home || listing`), and pull-requests is neither. The phone showed messages
// and the composer instead of the open PR list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../web/app/chat-console.jsx", import.meta.url), "utf8");

test("the PRs level renders the PR list instead of the project chat", () => {
  assert.match(source, /prsView \? null : <ChatContainerRoot/);
  assert.match(source, /\{prsView && !patterns && !composing && <div [^>]*className="min-h-0 flex-1 overflow-y-auto px-3 py-3"><PrFlow\/><\/div>\}/);
  assert.equal(source.includes("{ready && (home || listing)"), true);
  const gate = source.indexOf("{ready && (home || listing)");
  const prsMount = source.indexOf("{prsView && !patterns && !composing");
  assert.ok(prsMount > gate, "the PRs mount is outside the Home/Sessions gate");
  assert.match(source, /!tasksView && !prsView && !composing/, "the composer stays off the PRs level");
});
