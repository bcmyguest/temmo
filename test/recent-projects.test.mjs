// The projects this browser opened last (web/lib/recent-projects.js), which order the phone's project row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RECENT_KEY, RECENT_MAX, createRecent } from "../web/lib/recent-projects.js";

const storage = () => {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: key => { map.delete(key); } };
};

test("the project opened last comes first, once, and a second page reads the same list", () => {
  const box = storage();
  const recent = createRecent(box);
  for (const id of ["alpha", "beta", "alpha", ""]) recent.open(id);
  assert.deepEqual(recent.read(), ["alpha", "beta"]);
  assert.deepEqual(createRecent(box).read(), ["alpha", "beta"]);
});

test("the list is bounded and sign-out empties it", () => {
  const recent = createRecent(storage());
  for (let at = 0; at < RECENT_MAX + 3; at++) recent.open("p" + at);
  assert.equal(recent.read().length, RECENT_MAX);
  assert.equal(recent.read()[0], "p" + (RECENT_MAX + 2));
  recent.clear();
  assert.deepEqual(recent.read(), []);
});

test("storage that is damaged, refused or absent reads as an empty list", () => {
  const damaged = storage();
  for (const text of ["{", "{}", "[1,null]"]) {
    damaged.setItem(RECENT_KEY, text);
    assert.deepEqual(createRecent(damaged).read(), []);
  }
  const refused = () => { throw new Error("refused"); };
  const recent = createRecent({ getItem: refused, setItem: refused, removeItem: refused });
  recent.open("alpha");
  recent.clear();
  assert.deepEqual(recent.read(), []);
  assert.deepEqual(createRecent(undefined).read(), []);
});
