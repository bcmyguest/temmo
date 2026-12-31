import assert from "node:assert/strict";
import { test } from "node:test";
import { SINCE_FOLD_ROWS, SINCE_ROWS, sinceCard, sinceRows } from "../web/server/since.ts";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const failed = count => ({ name: "demo", sessions: Array.from({ length: count }, (_, i) => ({ id: `codex#${String(i).padStart(12, "0")}`, online: false, offlineReason: "process exited", seenAt: NOW + (i + 1) * 1000 })) });

test("the card sends the folded rows after its first six, up to the bound, and counts the rest", () => {
  const fits = sinceCard([failed(SINCE_ROWS + 3)], NOW);
  assert.equal(fits.rows.length, SINCE_ROWS);
  assert.equal(fits.more, 3);
  assert.equal(fits.folded.length, 3);
  assert.equal(fits.cut, 0);
  assert.deepEqual(fits.folded.map(row => row.session), sinceRows([failed(SINCE_ROWS + 3)], NOW).slice(SINCE_ROWS).map(row => row.session));
  assert.equal(fits.folded[0].at < fits.rows.at(-1).at, true, "folded rows continue the newest-first order");
});

test("past the bound the card names the true number and says how many it did not send", () => {
  const total = SINCE_ROWS + SINCE_FOLD_ROWS + 10;
  const card = sinceCard([failed(total)], NOW);
  assert.equal(card.rows.length, SINCE_ROWS);
  assert.equal(card.more, total - SINCE_ROWS);
  assert.equal(card.folded.length, SINCE_FOLD_ROWS);
  assert.equal(card.cut, 10);
  assert.equal(card.rows.length + card.more, total, "rows and more count every row");
});

test("no folded rows when the card shows every row", () => {
  const card = sinceCard([failed(SINCE_ROWS)], NOW);
  assert.deepEqual(card.folded, []);
  assert.equal(card.cut, 0);
  assert.equal(card.more, 0);
});
