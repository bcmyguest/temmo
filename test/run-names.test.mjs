// The names of a comparison's runs: what sets each apart, when they may change, and that the reviewer sees none of them.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { blindText } from "../lib/attempt-review.ts";
import { readComparison, sessionRunNames, settleNames, writeComparison } from "../lib/comparison.ts";
import { runNames, runWords } from "../lib/run-names.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { appendTurnUsage, turnRecords } from "../lib/turn-usage.ts";
import { notice } from "../web/server/push.ts";
import { commaList } from "../web/lib/compare.ts";
import { tempDir } from "./helpers/tmp.mjs";

const THREAD = "th_0123456789abcdef";
const named = (...runs) => runNames(runs.map(([harness, model, reported]) => ({ harness, model, reported }))).map(({ name }) => name);

test("a run is named after what sets it apart", () => {
  assert.deepEqual(named(["claude", "claude-opus-5-6"], ["claude", "claude-sonnet-5"]), ["Opus 5.6", "Sonnet 5"]);
  assert.deepEqual(named(["claude", "claude-opus-5-6"], ["cursor", "claude-opus-5-6"]), ["Opus 5.6 in Claude", "Opus 5.6 in Grok"]);
  assert.deepEqual(named(["cursor", "claude-opus-5-6"], ["cursor", "claude-opus-5-6-thinking-high"]), ["Opus 5.6", "Opus 5.6 thinking high"]);
  assert.deepEqual(named(["claude", "opus"], ["claude", "opus[1m]"]), ["Opus", "Opus 1M"]);
  assert.deepEqual(named(["opencode", "zen/qwen4"], ["opencode", "lemonade/qwen4"]), ["qwen4 from zen", "qwen4 from lemonade"]);
  assert.deepEqual(named(["codex", "gpt-5"], ["codex", "gpt-5"], ["claude"]), ["gpt-5, run 1", "gpt-5, run 2", "Claude default model"]);
  assert.deepEqual(named(["cursor", "claude-opus-5-6-high"], ["cursor", "claude-opus-5-6"], ["claude", "claude-opus-5-6"]), ["Opus 5.6 high in Grok", "Opus 5.6 in Grok", "Opus 5.6 in Claude"]);
});

test("the model a session reports names a run without a picked version, and no other", () => {
  assert.deepEqual(named(["claude", undefined, "claude-opus-5-6"], ["claude", "opus", "claude-opus-5-6"]), ["Opus 5.6, run 1", "Opus 5.6, run 2"]);
  assert.deepEqual(named(["claude", "claude-opus-5-5", "claude-opus-5-6"], ["claude"]), ["Opus 5.5", "Claude default model"]);
});

test("a short name fits a button, keeps what sets the run apart and is never shared", () => {
  const long = "qwen4-coder-480b-a35b-instruct-";
  const runs = runNames([{ harness: "opencode", model: `zen/${long}fp8` }, { harness: "opencode", model: `zen/${long}fp4` }, { harness: "opencode", model: `zen/${long}fp4` }]);
  const shorts = runs.map(({ name, short }) => short ?? name);
  assert.equal(new Set(shorts).size, 3);
  assert.ok(shorts.every((short) => short.length <= 30), shorts.join(" | "));
  assert.match(shorts[2], /, run 2$/);
  // These differ only in the middle, where a short name is cut.
  const middle = runNames(["aaaaaaaaaaaaaaaa-1-bbbbbbbbbbbbbbbb", "aaaaaaaaaaaaaaaa-2-bbbbbbbbbbbbbbbb"].map((model) => ({ harness: "codex", model })));
  assert.equal(new Set(middle.map(({ name, short }) => short ?? name)).size, 2);
  assert.deepEqual(runNames([{ harness: "opencode" }, { harness: "opencode" }]).map(({ short }) => short), ["OpenCode default, run 1", "OpenCode default, run 2"]);
  assert.equal(runNames([{ harness: "claude", model: "claude-opus-5-6" }])[0].short, undefined);
});

function stored(t, fields) {
  const cfg = { stateDir: tempDir(t, "temmo-run-names-"), project: "shop" };
  mkdirSync(join(cfg.stateDir, cfg.project), { recursive: true });
  writeComparison(cfg, { v: 1, thread: THREAD, project: "shop", prompt: "Do it", base: "a".repeat(40), from: "main", createdAt: 1, ...fields });
  return cfg;
}

const session = (n) => "claude#" + `${n}`.repeat(16);
const own = (cfg, n, fields = {}) => writeOwned(cfg, { v: 1, address: session(n), peer: "claude", harness: "claude", label: `${n}`.repeat(16), session: `${n}`.repeat(16), project: "shop", attempt: { of: THREAD, n }, status: "idle", approvals: [], ...fields });
const reports = (cfg, n, model) => appendTurnUsage(join(cfg.stateDir, cfg.project, "turn-usage.jsonl"), turnRecords([], { harness: "claude", model, ts: 1, run: null, node: null, pr: null, address: session(n) }));

test("names settle once: a later report changes nothing", (t) => {
  const cfg = stored(t, { naming: true, attempts: [{ n: 1, harness: "claude", name: "Claude default model", branch: "a", state: "started" }, { n: 2, harness: "claude", model: "claude-sonnet-5", name: "Sonnet 5", branch: "b", state: "started" }] });
  for (const n of [1, 2]) own(cfg, n);
  reports(cfg, 1, "claude-opus-5-6");
  assert.deepEqual(settleNames(cfg, THREAD, () => undefined).attempts.map(({ name }) => name), ["Opus 5.6", "Sonnet 5"]);
  reports(cfg, 1, "claude-haiku-5-5");
  settleNames(cfg, THREAD, () => undefined);
  assert.deepEqual(readComparison(cfg, THREAD).attempts.map(({ name }) => name), ["Opus 5.6", "Sonnet 5"]);
  assert.deepEqual([...sessionRunNames(cfg)], [[session(1), "Opus 5.6"], [session(2), "Sonnet 5"]]);
});

test("a comparison saved with the old names keeps them", (t) => {
  const cfg = stored(t, { attempts: [1, 2].map((n) => ({ n, harness: "claude", name: `Claude ${n}`, branch: `b${n}`, state: "started" })) });
  own(cfg, 1);
  reports(cfg, 1, "claude-opus-5-6");
  assert.deepEqual(settleNames(cfg, THREAD, () => undefined).attempts.map(({ name }) => name), ["Claude 1", "Claude 2"]);
});

test("the blind reviewer sees no run's name, model or version", () => {
  const picked = [{ harness: "claude", reported: "claude-opus-5-6" }, { harness: "cursor", model: "claude-sonnet-5-1-thinking-high" }, { harness: "opencode", model: "lemonade/Qwen4-35B-A3B-Gufo" }];
  const own = runWords(runNames(picked).map((name, index) => ({ ...picked[index], ...name, branch: `compare/x-${index + 1}` })));
  const hidden = ["Opus 5.6", "opus-5.6", "OPUS 5.6", "claude-opus-5-6", "Claude Opus 5.6", "claude 5.6", "Sonnet 5.1 thinking high", "sonnet-5-1", "claude-opus-5-5-20260101", "Haiku 5.5", "Qwen4-35B-A3B-Gufo", "qwen4 35b a3b gufo", "lemonade/Qwen4-35B-A3B-Gufo", "Grok", "OpenCode", "GPT 5.6", "gpt-5.6-codex", "compare/x-2"];
  for (const name of hidden) assert.match(blindText(`+// written by ${name} today`, own), /^\+\/\/ written by (\[agent\][ /]?)+ today$/, name);
  const code = "+const opus = track(5); // a magnum opus, version 5.6 of 35 items";
  assert.equal(blindText(code, own), code);
});

test("a list of names that hold commas uses semicolons, and a notification names the run", () => {
  assert.equal(commaList(["Opus 5.6, run 1", "Opus 5.6, run 2"]), "Opus 5.6, run 1; Opus 5.6, run 2");
  assert.equal(commaList(["Opus 5.6", "Sonnet 5"]), "Opus 5.6, Sonnet 5");
  const ask = { project: "shop", kind: "question", id: "q1", sender: session(1), text: "Which one?" };
  assert.equal(notice({ ...ask, run: "Opus 5.6, run 1" }).title, "Question · Opus 5.6, run 1");
  assert.equal(notice(ask).title, "Question · " + session(1));
});
