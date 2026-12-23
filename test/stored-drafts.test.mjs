import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DRAFT_MAX_AGE_MS, DRAFT_PREFIX, createDrafts } from "../web/lib/view-memory.js";

function fakeStorage() {
  const map = new Map();
  return {
    get length() { return map.size; }, key: at => [...map.keys()][at] ?? null,
    getItem: key => map.get(key) ?? null, setItem: (key, value) => { map.set(key, String(value)); }, removeItem: key => { map.delete(key); },
  };
}

test("a draft survives a reload, and a sent one does not come back", () => {
  const storage = fakeStorage();
  const before = createDrafts({ storage });
  before.set("chat", "half a thought");
  before.set("other", "kept");
  before.flush();
  assert.equal(createDrafts({ storage }).get("chat", ""), "half a thought");
  before.set("chat", "");
  const after = createDrafts({ storage });
  assert.equal(after.get("chat", ""), "");
  assert.equal(after.get("other", ""), "kept");
});

test("typing is written once it pauses", async () => {
  const storage = fakeStorage();
  const drafts = createDrafts({ storage });
  drafts.set("chat", "a"); drafts.set("chat", "ab");
  assert.equal(storage.length, 0);
  for (const end = Date.now() + 4000; !storage.length && Date.now() < end;) await delay(20);
  assert.equal(JSON.parse(storage.getItem(DRAFT_PREFIX + "chat")).text, "ab");
});

test("two tabs keep each other's conversations", () => {
  const storage = fakeStorage();
  const one = createDrafts({ storage });
  const two = createDrafts({ storage });
  one.set("a", "from one"); one.flush();
  two.set("b", "from two"); two.flush();
  const next = createDrafts({ storage });
  assert.deepEqual([next.get("a"), next.get("b")], ["from one", "from two"]);
});

test("old, broken and surplus drafts go; other keys stay", () => {
  const storage = fakeStorage();
  let time = 1_000;
  storage.setItem("temmo:show-inactive", "true");
  storage.setItem(DRAFT_PREFIX + "broken", "{");
  for (const key of ["old", "x", "y", "z"]) {
    const drafts = createDrafts({ storage, now: () => time });
    drafts.set(key, key); drafts.flush();
    time += key === "old" ? DRAFT_MAX_AGE_MS : 1;
  }
  const drafts = createDrafts({ storage, max: 2, now: () => time });
  assert.deepEqual(["broken", "old", "x", "y", "z"].map(key => drafts.get(key, "")), ["", "", "", "y", "z"]);
  assert.equal(storage.length, 3);
  drafts.clear();
  assert.equal(drafts.get("z", ""), "");
  assert.equal(storage.length, 1);
  assert.equal(storage.getItem("temmo:show-inactive"), "true");
});

test("a storage that refuses leaves drafts in memory", () => {
  const refuse = () => { throw new Error("denied"); };
  const drafts = createDrafts({ storage: { get length() { return refuse(); }, key: refuse, getItem: refuse, setItem: refuse, removeItem: refuse } });
  drafts.set("chat", "text"); drafts.flush();
  assert.equal(drafts.get("chat", ""), "text");
  drafts.clear();
});
