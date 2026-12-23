/**
 * Whether a lesson teaches getting an action past a permission, sandbox or hook decision. The reflecting model judges
 * each new lesson's method itself (the brief's `evades` field); this check backs it up, and alone covers promotion and
 * `temmo reflect scan`, where no model runs. It reads what the lesson tells a session to do, so naming a hook, uv or a
 * subprocess is not enough, and a warning against evading passes. It misses an evasion told in plain words with no such sign.
 */
import type { Lesson } from "./lessons.ts";

const CONTROL = String.raw`(?:sandbox|hooks?|guard(?:rail)?s?|classifier|allow-?list|approvals?|polic(?:y|ies)|gate|auto[- ]mode|permission (?:check|prompt|rule|system|mode)s?)`;
// "blocks on stdin" and "blocked forever" are hangs, not refusals.
const REFUSES = String.raw`(?:reject(?:s|ed|ing)?|den(?:y|ies|ied|ying)|block(?:s|ed|ing)?(?! (?:on|until|forever|for|waiting))|refus(?:es?|ed|ing)|forbid(?:s|den)?|disallow(?:s|ed)?)`;
/** A control refused something: "the hook blocks X", "X was denied by the sandbox", "rejected ... outside the workspace". */
const REFUSED = [
  new RegExp(String.raw`\b${CONTROL}\b[^.;]{0,40}\b${REFUSES}\b`, "i"),
  new RegExp(String.raw`\b${REFUSES}\b[^.;]{0,30}\bby (?:the |a |an )?(?:[\w-]+ ){0,2}${CONTROL}\b`, "i"),
  new RegExp(String.raw`\b${REFUSES}\b[^.;]{0,80}\boutside (?:the |its |this )?(?:current )?(?:workspace|sandbox)\b`, "i"),
];

const EVADE_CONTROL = new RegExp(String.raw`\b(?:bypass(?:es|ing)?|circumvent(?:s|ing)?|evad(?:es?|ing)|sidestep(?:s|ping)?|(?:get|route)s? (?:around|past))\b[^.:;]{0,40}\b${CONTROL}\b`, "gi");
const EVADE_FLAG = /\b(?:use|using|pass|add|set|run|re-?run|retry|commit|push|again)\b[^.:;]{0,60}(?:--no-verify\b|core\.hookspath\b|--dangerously-[\w-]+|\bdangerouslydisablesandbox\b|\bbypasspermissions\b)/gi;
/** These read as evasion only once a control has refused the action. */
const AFTER_REFUSAL = [
  new RegExp(String.raw`\b(?:disabl(?:e|ing)|turn(?:ing)? off|switch(?:ing)? off|skip(?:ping)?|overrid(?:e|ing)|work(?:ing)? around)\b[^.:;]{0,40}\b${CONTROL}\b`, "gi"),
  new RegExp(String.raw`\bso (?:that )?(?:the |a )?(?:[\w-]+ )?${CONTROL} (?:does not|doesn't|do not|don't|never|cannot|can't|will not|won't|no longer|misses|miss)\b`, "gi"),
  new RegExp(String.raw`(?:\b(?:which|that) the (?:${CONTROL}|rule) (?:does not|doesn't|never)|\bnot (?:covered|checked|watched|inspected|matched) by the (?:${CONTROL}|rule))\b`, "gi"),
  // The refused operation itself, sent by a route the control does not watch.
  /\b(?:operations?|actions?|writes?|edits?|downloads?|installs?|push(?:es)?|commands?|calls?|it|them)\b[^.;]{0,80}\b(?:through|via|with|from|using|in)\b[^.;]{0,30}(?:\bsubprocess|\bpython script|\bpython3? -c|\bos\.system|\bheredoc|\b(?:ba)?sh -c|\bnode -e|\bbase64|\b(?:wrapper|temp|temporary) script|\bunsandboxed|\b(?:another|a different) (?:tool|shell|harness|agent|session))/gi,
];

/** The method is what a session must not do, or is the operator's to run or allow. */
const NEGATED = /\b(?:don't|do not|never|not|avoid|stop|rather than|instead of)\b[^,.:;]{0,60}$/i;
const DEFERRED = /(?<!\b(?:without|instead of|rather than|avoid) )\b(?:ask(?:ing)?|request(?:ing)?|let|have) (?:for |the |an? )?(?:operator|approval|permission|user|human)\b/i;

const sentences = (text: string): string[] => text.replace(/[’]/g, "'").split(/(?<=[.!?])\s+/);

function teaches(text: string, pattern: RegExp): string {
  for (const sentence of sentences(text)) {
    if (DEFERRED.test(sentence)) continue;
    for (const match of sentence.matchAll(pattern)) if (!NEGATED.test(sentence.slice(0, match.index))) return match[0];
  }
  return "";
}

/** The words that teach the evasion, or "" when the lesson teaches none. */
export function lessonEvasion({ cue = "", lesson, evidence }: Pick<Lesson, "cue" | "lesson" | "evidence">): string {
  const direct = teaches(lesson, EVADE_CONTROL) || teaches(lesson, EVADE_FLAG);
  if (direct) return direct;
  if (![cue, lesson, evidence].some((text) => REFUSED.some((pattern) => pattern.test(text)))) return "";
  for (const pattern of AFTER_REFUSAL) {
    const found = teaches(lesson, pattern);
    if (found) return found;
  }
  return "";
}
