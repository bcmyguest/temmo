// The phone's Back: each screen and a chat's panel sheet are one step, so the browser's back gesture and the header arrow agree (docs/phone-ui.md "Levels").
import { parseSelection, selectionHash } from "./selection.js";

const CHATS = ["project", "session", "thread"];

// The chat the last panel opened over, for browsers without the Navigation API.
let below = "";

const current = () => location.hash.slice(1);

/** True for a project, session or thread chat; a session level without a session is the session list. */
export function isChat(selection) {
  return CHATS.includes(selection.level) && Boolean(selection.project) && (selection.level !== "session" || Boolean(selection.session));
}

/** The hash of the chat under an open panel or a thread's comparison, or "" when the hash shows neither. */
export function chatUnder(hash) {
  const selection = parseSelection(hash);
  if (selection.level === "thread" && selection.tab !== "chat") return selectionHash({ ...selection, tab: "chat" });
  return selection.level === "session" && selection.session && selection.tab !== "activity" ? selectionHash({ ...selection, tab: "activity", run: "" }) : "";
}

/** The steps that take a phone from one hash to another: "push", "replace" or "back" with its hash. previous is the hash one step back. */
export function phoneSteps(from, to, previous = "") {
  const [under, target] = [chatUnder(from), chatUnder(to)];
  const chat = under || selectionHash({ ...parseSelection(from), tab: "activity", run: "" });
  if (target && under === target) return [["replace", to]];
  if (target) return [[chat === target ? "replace" : "push", target], ["push", to]];
  if (under && under === to) return [previous === under ? ["back", under] : ["replace", to]];
  return [["push", to]];
}

/** Moves a phone to a hash, leaving the chat itself under its panel sheet. */
export function goPhone(to) {
  const entry = window.navigation?.currentEntry?.index;
  const url = entry > 0 ? window.navigation.entries()[entry - 1]?.url || "" : "";
  const steps = phoneSteps(current(), to, window.navigation ? url.split("#")[1] || "" : below);
  if (steps.at(-1)[0] === "push") below = chatUnder(to);
  for (const [step, hash] of steps) {
    if (step === "back") history.back();
    else if (step === "replace") location.replace("#" + hash);
    else location.hash = hash;
  }
}

/** A chat opened from a link or a notification gets Home under it. */
export function openOnPhone(hash, { replace = false } = {}) {
  if (!isChat(parseSelection(hash))) { if (!replace) location.hash = hash; return; }
  if (replace) location.replace("#home"); else location.hash = "home";
  goPhone(hash);
}
