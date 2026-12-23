// The PR card's Merge now and the approved-reviews button are live only when the server would act on them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { approveAndLand, prRows } from "../lib/pr-flow.ts";
import { openableReviews, reviewKey } from "../web/server/land-reviews.ts";

const SHA = "a".repeat(40);
const ON = { TEMMO_FORGE_AUTO_MERGE: "1" };
const checks = { green: ["COMPLETED", "SUCCESS"], pending: ["IN_PROGRESS", ""], red: ["COMPLETED", "FAILURE"] };
const pr = (check) => ({
  number: 9, title: "t", url: "u", headRefName: "team/x", headRefOid: SHA, additions: 1, deletions: 0, state: "OPEN",
  statusCheckRollup: check ? [{ __typename: "CheckRun", name: "test", status: checks[check][0], conclusion: checks[check][1] }] : [],
});
const task = (accepted, risk) => ({ id: "build-a", ...(risk ? { risk } : {}), review: { branch: "team/x", commit: SHA, ...(accepted ? { decision: { action: "accept" } } : {}) } });

test("Merge now is offered exactly when the server accepts it, and the card carries the server's reason", async () => {
  for (const check of ["green", "pending", "red", ""]) for (const accepted of [true, false]) for (const risk of ["low", "high", ""]) for (const env of [{}, ON]) {
    const label = JSON.stringify({ check, accepted, risk, env });
    const tasks = [task(accepted, risk)];
    const [{ refusals: { direct } }] = prRows([pr(check)], tasks, env === ON);
    const merges = [];
    const run = async (_file, argv) => {
      if (argv[1] === "view") return { status: 0, stdout: JSON.stringify(pr(check)), stderr: "" };
      merges.push(argv);
      return { status: 0, stdout: "", stderr: "" };
    };
    // With auto-merge on, a PR that passes takes the auto-merge path, whose harness gate is not under test here.
    if (!direct.length && env === ON) continue;
    const refusal = await approveAndLand({ run, cwd: "/repo" }, 9, SHA, tasks, env, {}, true).then(() => "", error => error.message);
    assert.equal(direct.length === 0, refusal === "", label);
    assert.equal(merges.length, direct.length ? 0 : 1, label);
    if (direct.length) assert.equal(direct[0], refusal, label);
  }
});

test("every reason shows, not only the first", () => {
  const { auto, direct } = prRows([pr("pending")], [task(false, "high")], false)[0].refusals;
  assert.deepEqual(direct, ["the PR head is not approved", "checks pending"]);
  assert.deepEqual(auto, ["auto-merge is off (separate from auto-deploy)", "the PR head is not approved", "risk high may not auto-merge", "checks pending"]);
});

const review = (over = {}) => ({ branch: "builder/x", commit: SHA, submission: "s", at: 1, check: { code: 0 }, ...over });
const asked = (id, over = {}) => ({ id, status: "review", blockers: [], question: { answer: { text: "Merge when green", by: "operator:t" } }, review: review(), ...over });
const store = (...items) => ({ list: () => items, get: id => items.find(item => item.id === id) });

test("only reviews the batch would open a PR for are counted", () => {
  const tasks = store(
    asked("ready"), asked("unanswered", { question: null }), asked("red", { review: review({ check: { code: 1 } }) }),
    asked("blocked", { blockers: ["ready"] }), asked("decided", { review: review({ decision: { action: "accept" } }) }),
  );
  const projects = [{ name: "p", tasks }];
  assert.equal(openableReviews(projects, new Set()), 1);
  assert.equal(openableReviews([{ name: "p", tasks: store() }], new Set()), 0);
  assert.equal(openableReviews(projects, new Set([reviewKey(review())])), 0, "a review whose PR is open is not offered again");
  assert.equal(openableReviews(projects, new Set([reviewKey(review({ commit: "b".repeat(40) }))])), 1, "a new submission counts again");
});

test("the button carries the count, and draws nothing with no review to open and no run to report", async () => {
  await swc.loadBindings();
  const { code } = await swc.transform(readFileSync(new URL("../web/app/land-reviews.jsx", import.meta.url), "utf8"), {
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const require = createRequire(import.meta.url), components = {};
  new Function("require", "exports", code)(id => id === "@/components/ui/button" ? { Button: "button" } : require(id), components);
  const draw = (openable, landing = {}) => renderToStaticMarkup(createElement(components.LandReviews, { openable, landing: { running: false, receipts: [], ...landing } }));
  assert.equal(draw(0), "");
  assert.match(draw(3), /<button[^>]*>[^<]*3[^<]*<\/button>/);
  assert.match(draw(0, { running: true }), /<button[^>]*disabled/);
  const done = draw(0, { finished: true, receipts: [{ project: "p", id: "a", opened: true, detail: "PR u" }] });
  assert.doesNotMatch(done, /<button/);
  assert.match(done, /p\/a · PR opened/);
});
