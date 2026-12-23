// The views memory (web/lib/view-memory.js): where the operator was, kept through a reload and dropped at sign-out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { VIEWS_KEY, createViews } from "../web/lib/view-memory.js";

const fakeStorage = () => {
  const rows = new Map();
  return { getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, value), removeItem: key => rows.delete(key) };
};

test("views survive a reload of the tab, and sign-out removes them", () => {
  const storage = fakeStorage(), views = createViews({ storage });
  views.set("scroll tasks demo agenda", 1200);
  views.set("task view demo", "board");
  views.flush();
  const reloaded = createViews({ storage });
  assert.deepEqual([reloaded.get("scroll tasks demo agenda"), reloaded.get("task view demo")], [1200, "board"]);
  reloaded.clear();
  assert.equal(storage.getItem(VIEWS_KEY), null);
  assert.equal(reloaded.get("task view demo", "agenda"), "agenda");
});

test("damaged or refused storage leaves the views in memory", () => {
  const damaged = fakeStorage();
  damaged.setItem(VIEWS_KEY, "{not json");
  const refused = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("denied"); } };
  for (const storage of [damaged, refused, undefined]) {
    const views = createViews({ storage });
    views.set("home", { scrollTop: 40 });
    views.flush();
    assert.deepEqual(views.get("home"), { scrollTop: 40 });
    views.clear();
    assert.equal(views.get("home"), undefined);
  }
});
