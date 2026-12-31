// What each invented agent and the operator said and did. Every step is [minutes ago, kind, ...]; fixture.mjs turns it into bus events.
// ask: the operator writes to the agent. reply: the agent answers the operator. text, read, edit, write, run, tell and stop are the agent's own work.
import { API, PROJECT } from "./checkouts.mjs";

const REPO = "https://github.com/example/";
// The one task of the comparison (comparison.mjs), as the operator wrote it.
const NOTE_TASK = "Show a note on a product card when only a few are left.";

export const AGENTS = {
  lead: {
    project: PROJECT, peer: "claude", session: "a1f0c3d2e4b5968a", tree: "checkout", fields: { model: "opus-5-5", identityName: "Checkout lead" }, working: true,
    steps: [
      [38, "ask", "Failed webhook deliveries retry every second, forever. Make them back off, and stop after five tries."],
      [37.6, "text", "I will look at how a delivery is sent first."],
      [37.4, "read", "src/checkout/webhook.ts", "Read 11 lines"],
      [37, "text", "`deliver` waits a fixed second between tries and never gives up. I will double the wait each time and throw a `DeliveryError` after the fifth try."],
      [36.2, "edit", "src/checkout/webhook.ts", "    await sleep(WAIT_MS);", "    if (attempt === MAX_TRIES) throw new DeliveryError(event.id, response.status);\n    await sleep(WAIT_MS * 2 ** (attempt - 1));"],
      [35, "edit", "src/checkout/webhook.test.ts", "", "test(\"delivery stops after five tries\", async () => {\n  await expect(deliver(broken)).rejects.toThrow(DeliveryError);\n  expect(waits).toEqual([1000, 2000, 4000, 8000]);\n});"],
      [34, "run", "npm test -- webhook", "12 passed, 0 failed"],
      [33.5, "text", "Retries now back off and stop after **5 tries**, with waits of 1, 2, 4 and 8 seconds. All 12 webhook tests pass."],
      [33, "reply", "Retries wait 1, 2, 4 and 8 seconds, then stop at the fifth try. All 12 webhook tests pass.\n\nWhat should happen to an event that fails five times: drop it, or keep it for a manual resend?"],
      [24, "ask", "Keep it, and make sure the log shows the original error."],
      [23.5, "text", "`DeliveryError` already carries the event id and the status, so the queue can keep the event and log the first cause. I will ask for a check of the error copy while I test that."],
      [23, "tell", "helper", "Please check the messages in src/checkout/errors.ts against the new five try limit."],
      [21, "run", "npm test -- queue", "9 passed, 0 failed"],
      [14, "edit", "src/checkout/errors.ts", "  declined: \"Payment declined. Retry\",\n  offline: \"Connection lost. Retry\",", "  declined: \"Payment declined. Try again\",\n  offline: \"Connection lost. Try again\","],
      [12, "run", "npm test -- checkout", "31 passed, 0 failed"],
      [11, "reply", "Done. A failed event stays in the queue, the log shows its first error, and both checkout messages now say **Try again**. All 31 checkout tests pass.\n\nThe branch is ready to push."],
      [4, "ask", "Good work. Write a short pull request description, then push it."],
      [3.6, "run", "git diff --stat main", " src/checkout/errors.ts       | 4 ++--\n src/checkout/webhook.test.ts | 5 +++++\n src/checkout/webhook.ts      | 7 +++++--\n 3 files changed, 12 insertions(+), 4 deletions(-)"],
      [3, "text", "The description covers the three changed files: the retry limit, its test and the error copy. I will open the pull request after the push."],
      [2.6, "reply", "The description is ready: what changed, why five tries, and how to resend a failed event. I asked for permission to push the branch, and I open the pull request as soon as you allow it."],
    ],
  },
  helper: {
    project: PROJECT, peer: "codex", session: "b2e1d4c3f5a6978b", tree: "checkout", fields: { model: "gpt-5.5-codex", identityName: "Error copy" }, parent: "lead", working: true,
    steps: [
      [22.6, "text", "I will read every checkout message and compare it with the new limit."],
      [22, "read", "src/checkout/errors.ts", "Read 4 lines"],
      [19, "text", "The copy is clear. Both messages end in Retry, which reads like a label; Try again tells the buyer what to do."],
      [18.5, "tell", "lead", "The copy is clear. Change Retry to Try again in both messages; nothing else needs to change."],
      [17, "ask", "Does the declined message fit on one line on a small phone?"],
      [16.4, "run", "npm run measure -- errors --width 360", "declined: 1 line\noffline: 1 line"],
      [16, "reply", "Yes. Both messages fit on one line at 360 px, with the button beside them."],
      [6, "ask", "Please check the German messages as well."],
      [5.4, "read", "src/checkout/errors.de.ts", "Read 4 lines"],
      [5, "reply", "The German messages use the word for repeat, which has the same problem. I am changing both and measuring them at 360 px."],
      [1.5, "text", "The first German message fits on one line. The second wraps, so I am looking for a shorter one."],
    ],
  },
  settings: {
    project: PROJECT, peer: "claude", session: "c3d2e5f4a6b7089c", tree: "settings", fields: { model: "sonnet-5-5", identityName: "Settings" },
    steps: [
      [95, "ask", "Save disappears on small phones. Keep it on screen and tighten the spacing."],
      [94.5, "text", "The save bar sits under the tab bar at 360 px. I will pin it above the tabs and reduce the gaps."],
      [94, "read", "src/settings/page.css", "Read 2 lines"],
      [93, "edit", "src/settings/page.css", ".save-bar { position: static; }", ".save-bar { position: sticky; bottom: var(--tab-bar-height); }"],
      [92, "run", "npm test -- settings", "8 passed, 0 failed"],
      [91, "text", "Save stays on screen at 360 px and the gaps are tighter. All 8 settings tests pass."],
      [90, "reply", "Save now stays above the tab bar at 360 px, and the page is 40 px shorter. All 8 settings tests pass. Shall I open a pull request?"],
      [84, "ask", "Yes, open it."],
      [83, "run", "gh pr create --fill", REPO + "harbor-web/pull/41"],
      [82, "reply", "Pull request #41 is open and both checks pass. It changes the layout of every settings page, so it waits for your answer before it merges."],
      [81.5, "stop"],
    ],
  },
  spacing: {
    project: PROJECT, peer: "codex", session: "1829d0e9f1a2534b", tree: "spacing", fields: { model: "gpt-5.5", identityName: "Settings groups" },
    steps: [
      [345, "ask", "The notification switches on the settings page run together. Group them."],
      [344, "read", "src/settings/notifications.tsx", "Read 7 lines"],
      [343, "text", "Six switches sit in one list. Three are about orders and three about the shop, so two titled groups fit."],
      [340, "edit", "src/settings/notifications.tsx", "    {all.map(row)}", "    <Group title=\"Orders\">{orders.map(row)}</Group>\n    <Group title=\"Shop\">{shop.map(row)}</Group>"],
      [338, "run", "npm test -- notifications", "7 passed, 0 failed"],
      [337, "reply", "The switches now sit in two groups, **Orders** and **Shop**. All 7 tests pass. Do you want a line under each title as well?"],
      [330, "ask", "No, the titles are enough. Open a pull request."],
      [329, "run", "gh pr create --fill", REPO + "harbor-web/pull/38"],
      [328, "text", "Pull request #38 is open. I am waiting for its two checks."],
      [320, "reply", "Pull request #38 has merged with both checks green. Nothing is left to do here."],
      [319.5, "stop"],
    ],
  },
  copy: {
    project: PROJECT, peer: "cursor", session: "d4e3f6a5b7c8190d", tree: "onboarding", fields: { model: "sonnet-5-5", identityName: "Copy review" },
    steps: [
      [52, "ask", "Review the welcome screen. A new seller should know what to do within five seconds."],
      [51.5, "read", "src/onboarding/welcome.tsx", "Read 7 lines"],
      [51, "text", "Two lines repeat the same promise, and neither says what to do first. I will replace both."],
      [49, "edit", "src/onboarding/welcome.tsx", "    <h1>Welcome to the best way to sell online</h1>\n    <p>The simplest way to sell online, for everyone.</p>", "    <h1>Open your shop today</h1>\n    <p>Add a product, share the link, get paid.</p>"],
      [48, "reply", "The welcome text went from 16 words to 12:\n\n> **Open your shop today**\n> Add a product, share the link, get paid."],
      [42, "ask", "Much better. The button still says Submit, though."],
      [41.4, "text", "Submit says nothing about the shop. Two labels fit the button at 360 px, so I will ask which one you want."],
      [41, "reply", "Two labels fit: **Start free** and **Create account**. I sent you the choice; the page is ready apart from that word."],
    ],
  },
  exporter: {
    project: API, peer: "opencode", session: "e5f4a7b6c8d9201e", tree: "invoice", fields: { model: "openai/gpt-5.5-codex", identityName: "Export columns" },
    steps: [
      [300, "ask", "Accounting needs the invoice number and the date in the CSV export."],
      [299, "text", "The export builds its rows in `src/export/csv.ts`. I will add the two columns there."],
      [298, "read", "src/export/csv.ts", "Read 4 lines"],
      [296, "edit", "src/export/csv.ts", "const columns = [\"customer\", \"total\"];", "const columns = [\"number\", \"date\", \"customer\", \"total\"];"],
      [294, "run", "npm test -- csv", "5 passed, 0 failed"],
      [292, "text", "Invoice number and date are in the export, before the customer. All 5 export tests pass."],
      [291, "reply", "The export now starts with the invoice number and the date. Which date format does accounting read: 2026-03-02, or 2 March 2026?"],
      [270, "ask", "2026-03-02. Open a pull request when the tests pass."],
      [269, "edit", "src/export/csv.ts", "row.date", "row.date.slice(0, 10)"],
      [268, "run", "npm test -- csv && gh pr create --fill", "6 passed, 0 failed\n" + REPO + "harbor-api/pull/17"],
      [267, "reply", "Pull request #17 is open. The date is in the 2026-03-02 format, with a test for it. It is approved and both checks pass, so you can land it."],
      [266, "stop"],
    ],
  },
  limits: {
    project: API, peer: "codex", session: "f607b8c7d9e0312f", tree: "limits", fields: { model: "gpt-5.5-codex", identityName: "Rate limits" }, working: true,
    steps: [
      [64, "ask", "Clients hit the rate limit without a warning. Send the limit, what is left, and when it resets."],
      [63, "text", "Only the limit is sent today. I will add the remaining quota and the reset time in `src/api/limits.ts`."],
      [62, "edit", "src/api/limits.ts", "  res.set(\"X-RateLimit-Limit\", String(quota.limit));", "  res.set(\"X-RateLimit-Limit\", String(quota.limit));\n  res.set(\"X-RateLimit-Remaining\", String(quota.remaining));\n  res.set(\"X-RateLimit-Reset\", String(quota.resetSeconds));"],
      [60, "run", "npm test -- limits", "6 passed, 1 failed\nreset header: expected a date, received 42"],
      [59, "text", "One test fails on the reset header: it expects a date, and the header sends seconds."],
      [58, "reply", "All three headers are sent, and #18 is open. One test still expects the reset as a date. Seconds are easier for a client to use. Shall I change the test?"],
      [20, "ask", "Yes, use seconds."],
      [19, "text", "Three tests share the old date helper. I will move all three to seconds, then run the whole suite."],
      [16, "edit", "test/helpers/quota.ts", "resetAt: new Date(now + 42_000)", "resetSeconds: 42"],
      [9, "reply", "The three tests that shared the date helper now read seconds. I am running the whole API suite before I push the fix to #18."],
      [3, "text", "212 of 340 tests have passed so far, with no failure."],
    ],
  },
  docs: {
    project: API, peer: "claude", session: "0718c9d8e0f1423a", tree: "docs", fields: { model: "sonnet-5-5", identityName: "Payments docs" },
    steps: [
      [1320, "ask", "Document how to check the payments webhook signature. A new customer should get it right the first time."],
      [1318, "read", "src/payments/signature.ts", "Read 38 lines"],
      [1312, "write", "docs/payments-webhook.md", "# Payments webhook\n\nEvery request carries a `Harbor-Signature` header: a time and an HMAC of the body."],
      [1310, "text", "The signature check is documented in `docs/payments-webhook.md`, in three steps."],
      [1309, "reply", "The page explains the check in three steps: reject an old time, compute the HMAC, compare in constant time. How old may a request be?"],
      [1290, "ask", "Five minutes."],
      [1289, "edit", "docs/payments-webhook.md", "1. Reject an old time.", "1. Reject a time more than five minutes old."],
      [1286, "reply", "Added. The page now says five minutes, the same limit the code uses. Pull request #16 has merged."],
      [1285, "stop"],
    ],
  },
};

// The threads, newest work first; unread keeps the dot on a thread the operator has not opened since its last reply.
/** Sessions of the comparison; last, so a sample chat a visitor opens is an ordinary one first. */
Object.assign(AGENTS, {
  noteFirst: {
    project: PROJECT, peer: "claude", session: "293ae1fa02b3645c", tree: "noteFirst", fields: { model: "opus-5-5", identityName: "Low stock note 1" }, task: NOTE_TASK,
    steps: [
      [29, "read", "src/catalog/card.tsx", "Read 6 lines"],
      [28, "text", "The card knows how many are in stock. I will name the limit and treat zero as its own case."],
      [26, "edit", "src/catalog/card.tsx", "    <p>{product.price}</p>", "    <p>{product.price}</p>\n    {note && <p className=\"stock\">{note}</p>}"],
      [25, "write", "src/catalog/card.test.tsx", "test(\"a sold-out product says so\", () => {\n  expect(card({ stock: 0 })).toContain(\"Sold out\");\n});"],
      [23, "run", "npm test", "34 passed, 0 failed"],
      [21.2, "text", "A card now says \"Only 3 left\" at 5 or fewer, and \"Sold out\" at zero. All 34 tests pass, 3 of them new."],
      [21.1, "stop"],
    ],
  },
  noteSecond: {
    project: PROJECT, peer: "codex", session: "3a4bf20b13c4756d", tree: "noteSecond", fields: { model: "gpt-5.5-codex", identityName: "Low stock note 2" }, task: NOTE_TASK,
    steps: [
      [29, "read", "src/catalog/card.tsx", "Read 6 lines"],
      [27, "edit", "src/catalog/card.tsx", "    <p>{product.price}</p>", "    <p>{product.price}</p>\n    {product.stock <= 5 && <p>Only {product.stock} left</p>}"],
      [25, "run", "npm test", "32 passed, 0 failed"],
      [24.2, "text", "The card shows \"Only 3 left\" when 5 or fewer are in stock. All 32 tests pass, 1 of them new."],
      [24.1, "stop"],
    ],
  },
});

export const THREADS = [
  { id: "th_00000000000000a1", title: "Checkout retry backoff", agents: ["lead", "helper"], unread: true },
  { id: "th_00000000000000a2", title: "Save button on small phones", agents: ["settings"], pr: [41, "open"] },
  { id: "th_00000000000000a3", title: "Onboarding copy", agents: ["copy"] },
  { id: "th_00000000000000a4", title: "Invoice CSV columns", agents: ["exporter"], pr: [17, "open"] },
  { id: "th_00000000000000a5", title: "Rate limit headers", agents: ["limits"], pr: [18, "open"], unread: true },
  { id: "th_00000000000000a6", title: "Payments webhook doc", agents: ["docs"], pr: [16, "merged"] },
  { id: "th_00000000000000a7", title: "Settings page polish", agents: ["spacing"], pr: [38, "merged"] },
  { id: "th_00000000000000a8", title: "Low stock note: two agents compared", agents: ["noteFirst", "noteSecond"], unread: true },
];

export const APPROVAL = { agent: "lead", minutes: 2.4, id: "3c4d5e6f7a8b", tool: "Bash", summary: "git push -u origin checkout-retry" };
export const QUESTION = { agent: "copy", minutes: 40.8, id: "5e6f7a8b9c0d", body: "Which label goes on the sign-up button?", options: ["Start free", "Create account"] };

// Project chat: what the operator and the agents post to everyone in a project; a milestone also shows under Recent progress.
export const CHANNELS = [
  { project: PROJECT, posts: [
    [110, "operator", "Goal for this week: a buyer on a small phone can check out without help."],
    [82, "settings", "Settings: Save stays on screen at 360 px. Pull request #41 is open.", "milestone"],
    [47.5, "copy", "Welcome screen: the new text is in, from 16 words to 12.", "milestone"],
    [10.8, "lead", "Checkout: deliveries stop after five tries, and 31 tests pass.", "milestone"],
  ] },
  { project: API, posts: [
    [1284, "docs", "Payments: the webhook signature page is live.", "milestone"],
    [310, "operator", "Accounting closes the month on Friday, so the CSV export comes first."],
    [266.5, "exporter", "Export: invoice number and date are in. Pull request #17 is approved and ready to land.", "milestone"],
    [57.5, "limits", "Rate limits: the three headers are sent. One old test needs a decision.", "milestone"],
  ] },
];
