// The model menu leads with the project's recent picks and the default, and New session opens on the last pick.
import { test } from "node:test";
import assert from "node:assert/strict";
import { modelGroups } from "../web/lib/new-session.js";
import { RECENT_MODELS_MAX, recentModels, rememberModel } from "../web/lib/model-memory.js";
import { initialChoice } from "../web/lib/start-default.js";

const MODELS = { claude: ["opus-5-5", "sonnet-5"], codex: ["gpt-5.6-sol", "gpt-5-codex", "gpt-5.1-codex-mini"] };
const startable = ["claude", "codex"];
const setting = { harness: "claude", model: "opus-5-5" };
const menu = (options) => modelGroups({ startable, models: MODELS, ...options }).map(({ harness, models }) => [harness, models]);

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)) };
}

test("the first pick's harness leads the menu, and picks lead their group in order", () => {
  assert.deepEqual(menu({ first: [{ harness: "codex", model: "gpt-5-codex" }, { harness: "claude", model: "sonnet-5" }, { harness: "codex", model: "gpt-5.1-codex-mini" }] }), [
    ["codex", ["gpt-5-codex", "gpt-5.1-codex-mini", "gpt-5.6-sol"]],
    ["claude", ["sonnet-5", "opus-5-5"]],
  ]);
});

test("repeated and unlisted picks change nothing", () => {
  const plain = menu();
  assert.deepEqual(menu({ first: [{ harness: "codex", model: "gone" }, { harness: "cursor", model: "x" }, { harness: "", model: "" }] }), plain);
  assert.deepEqual(menu({ first: [setting, setting] }), plain);
});

test("a recent pick past the menu's limit is still listed", () => {
  const many = Array.from({ length: 400 }, (_, i) => "m" + i);
  const [group] = modelGroups({ startable: ["codex"], models: { codex: many }, first: [{ harness: "codex", model: "m399" }] });
  assert.equal(group.models[0], "m399");
  assert.equal(group.models.length, 300);
});

test("a search ranks by match, not by recency", () => {
  const [[harness, models]] = menu({ query: "gpt-5-codex", first: [{ harness: "codex", model: "gpt-5.1-codex-mini" }] });
  assert.deepEqual([harness, models[0]], ["codex", "gpt-5-codex"]);
});

test("picks are kept per project, newest first, without repeats, up to the limit", () => {
  const storage = fakeStorage();
  rememberModel(storage, "alpha", setting);
  rememberModel(storage, "alpha", { harness: "codex", model: "gpt-5-codex" });
  rememberModel(storage, "alpha", setting);
  assert.deepEqual(recentModels(storage, "alpha"), [setting, { harness: "codex", model: "gpt-5-codex" }]);
  assert.deepEqual(recentModels(storage, "beta"), []);
  for (let i = 0; i < RECENT_MODELS_MAX + 3; i++) rememberModel(storage, "alpha", { harness: "codex", model: "m" + i });
  assert.equal(recentModels(storage, "alpha").length, RECENT_MODELS_MAX);
  assert.equal(recentModels(storage, "alpha")[0].model, "m" + (RECENT_MODELS_MAX + 2));
});

test("unreadable, blocked and missing storage read as no picks", () => {
  const blocked = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  for (const storage of [fakeStorage({ "temmo.models.recent:alpha": "{not json" }), blocked, undefined]) {
    assert.deepEqual(recentModels(storage, "alpha"), []);
    assert.doesNotThrow(() => rememberModel(storage, "alpha", setting));
  }
});

test("New session opens on the newest pick that can start, else on the default", () => {
  const open = (recent, extra = {}) => initialChoice({ startable, models: MODELS, setting, recent, ...extra });
  const last = { harness: "codex", model: "gpt-5-codex" };
  assert.deepEqual(open([last]), last);
  assert.deepEqual(open([]), setting);
  assert.deepEqual(open([{ harness: "codex", model: "gone" }, last]), last, "the next pick stands in for a model that left the list");
  assert.deepEqual(open([{ harness: "codex", model: "gone" }]), setting);
  assert.deepEqual(open([last], { startable: ["claude"] }), setting, "a harness that cannot start here");
  assert.deepEqual(open([last], { models: { claude: MODELS.claude } }), setting, "a list that has not loaded");
});
