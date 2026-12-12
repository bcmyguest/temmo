import { test } from "node:test";
import assert from "node:assert/strict";
import { modelGroups, rankGroups } from "../web/lib/new-session.js";
import { RECENT_MODELS_MAX, recentModels, rememberModel } from "../web/lib/model-memory.js";

const MODELS = {
  claude: ["opus-5-5", "sonnet-5"],
  codex: ["gpt-5.6-sol", "gpt-5-codex", "gpt-5.1-codex-mini"],
};

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)) };
}

test("the harness with the preferred pick comes first, and its recent model leads its group", () => {
  const groups = modelGroups({ startable: ["claude", "codex"], models: MODELS });
  const ranked = rankGroups(groups, [{ harness: "codex", model: "gpt-5-codex" }]);
  assert.deepEqual(ranked.map(group => group.harness), ["codex", "claude"]);
  assert.deepEqual(ranked[0].models, ["gpt-5-codex", "gpt-5.6-sol", "gpt-5.1-codex-mini"]);
  assert.deepEqual(ranked[1].models, ["opus-5-5", "sonnet-5"], "a group with no preferred pick keeps its order");
});

test("with no preferred picks, or only stale ones, the groups keep their order", () => {
  const groups = modelGroups({ startable: ["claude", "codex"], models: MODELS });
  assert.deepEqual(rankGroups(groups, []), groups);
  assert.deepEqual(rankGroups(groups, [{ harness: "codex", model: "gone" }, { harness: "cursor", model: "x" }]), groups);
  assert.deepEqual(rankGroups([], [{ harness: "codex", model: "gpt-5-codex" }]), []);
});

test("recent picks order harnesses by recency, and a later pick of the same harness is not repeated", () => {
  const groups = modelGroups({ startable: ["claude", "codex"], models: MODELS });
  const ranked = rankGroups(groups, [
    { harness: "claude", model: "sonnet-5" },
    { harness: "codex", model: "gpt-5.1-codex-mini" },
    { harness: "claude", model: "sonnet-5" },
  ]);
  assert.deepEqual(ranked.map(group => group.harness), ["claude", "codex"]);
  assert.deepEqual(ranked[0].models, ["sonnet-5", "opus-5-5"]);
  assert.deepEqual(ranked[1].models, ["gpt-5.1-codex-mini", "gpt-5.6-sol", "gpt-5-codex"]);
});

test("recent models are read per project, newest first, and bounded", () => {
  const storage = fakeStorage();
  assert.deepEqual(recentModels(storage, "alpha"), []);
  rememberModel(storage, "alpha", { harness: "claude", model: "opus-5-5" });
  rememberModel(storage, "alpha", { harness: "codex", model: "gpt-5-codex" });
  rememberModel(storage, "beta", { harness: "cursor", model: "composer-2.5" });
  assert.deepEqual(recentModels(storage, "alpha"), [{ harness: "codex", model: "gpt-5-codex" }, { harness: "claude", model: "opus-5-5" }]);
  assert.deepEqual(recentModels(storage, "beta"), [{ harness: "cursor", model: "composer-2.5" }]);
  rememberModel(storage, "alpha", { harness: "claude", model: "opus-5-5" });
  assert.deepEqual(recentModels(storage, "alpha").map(item => item.model), ["opus-5-5", "gpt-5-codex"], "a repeat moves to the front");
  for (let i = 0; i < RECENT_MODELS_MAX + 3; i++) rememberModel(storage, "alpha", { harness: "codex", model: "m" + i });
  assert.equal(recentModels(storage, "alpha").length, RECENT_MODELS_MAX);
});

test("an unreadable or empty choice is ignored, and storage errors do not throw", () => {
  const storage = fakeStorage({ "temmo.models.recent:alpha": "{not json" });
  assert.deepEqual(recentModels(storage, "alpha"), []);
  rememberModel(storage, "alpha", { harness: "claude", model: "" });
  rememberModel(storage, "alpha", null);
  assert.deepEqual(recentModels(storage, "alpha"), []);
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.deepEqual(recentModels(broken, "alpha"), []);
  assert.doesNotThrow(() => rememberModel(broken, "alpha", { harness: "claude", model: "opus-5-5" }));
  assert.deepEqual(recentModels(null, "alpha"), []);
  assert.doesNotThrow(() => rememberModel(null, "alpha", { harness: "claude", model: "opus-5-5" }));
});
