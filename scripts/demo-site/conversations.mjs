// The demo's threads as a visitor meets them: each thread's title, the operator's first words, a reply its feed shows, and each session chip with a line its chat shows.
export const CONVERSATIONS = [
  { project: "harbor-web", id: "th_00000000000000a1", title: "Checkout retry backoff", first: "Failed webhook deliveries retry every second", reply: "then stop at the fifth try",
    sessions: [["Checkout lead", "Retries now back off and stop after"], ["Error copy", "The copy is clear"]] },
  { project: "harbor-web", id: "th_00000000000000a2", title: "Save button on small phones", first: "Save disappears on small phones", reply: "Save now stays above the tab bar", sessions: [["Settings", "Save stays on screen at 360 px and the gaps"]] },
  { project: "harbor-web", id: "th_00000000000000a3", title: "Onboarding copy", first: "Review the welcome screen", reply: "The welcome text went from 16 words to 12", sessions: [["Copy review", "Two lines repeat the same promise"]] },
  { project: "harbor-api", id: "th_00000000000000a4", title: "Invoice CSV columns", first: "Accounting needs the invoice number", reply: "Which date format does accounting read", sessions: [["Export columns", "Invoice number and date are in the export"]] },
  { project: "harbor-api", id: "th_00000000000000a5", title: "Rate limit headers", first: "Clients hit the rate limit", reply: "All three headers are sent", sessions: [["Rate limits", "One test fails on the reset header"]] },
  { project: "harbor-api", id: "th_00000000000000a6", title: "Payments webhook doc", first: "Document how to check the payments webhook", reply: "The page explains the check in three steps", sessions: [["Payments docs", "The signature check is documented"]] },
  { project: "harbor-web", id: "th_00000000000000a7", title: "Settings page polish", first: "The notification switches", reply: "The switches now sit in two groups", sessions: [["Settings groups", "Six switches sit in one list"]] },
  { project: "harbor-web", id: "th_00000000000000a8", title: "Low stock note: two agents compared", first: "Show a note on a product card", reply: "Compare",
    sessions: [["Opus 5.5", "treat zero as its own case"], ["gpt-5.5-codex", "when 5 or fewer are in stock"]] },
];

export const PROJECTS = ["harbor-web", "harbor-api"];
export const CLOSED = "harbor-legacy";
export const PANEL_TABS = ["Diff", "PR", "Activity", "Tasks", "Raw"];
