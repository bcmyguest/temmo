// The names of a comparison's runs (docs/threads.md "Compare attempts"), computed here only: each says what sets its run apart.
import { modelName } from "../web/lib/model-name.ts";
import { HARNESS_LABELS } from "../web/lib/new-session.js";

const LABELS = new Map<string, string>(Object.entries({ ...HARNESS_LABELS, claude: "Claude" }));
// Claude's names for "the current one": they hold no version, so the model the session reports says more.
const ALIAS = /^(fable|opus|sonnet|haiku|best|opusplan)(\[1m\])?$/;
const CLAUDE_TAIL = /^(?:claude-)?(?:fable|opus|sonnet|haiku)-\d{1,2}(?:[-.]\d{1,2})?(?=$|[-[])/;
// What fits a button or a chip on a phone, and how much of the model stays however long the rest is.
const SHORT_MAX = 24;
const BASE_MIN = 10;
// A Claude model with its version, in words or as an id.
const CLAUDE_VERSION = /\b(?:(?:claude[ -]?)?(?:fable|opus|sonnet|haiku)|claude)[ -]?v?\d{1,2}(?:[.-]\d{1,2})?(?!\w)(?:-\d{8}\b)?/gi;

export type LabelOf = (harness: string) => string | undefined;
/** `reported` is the model its session says it runs. */
export type Run = { harness: string; model?: string; reported?: string };
export type RunName = { name: string; /** Set where the full name is too long for a button. */ short?: string };
/** `extra` is what follows the model, in the order it is read: its variant, its provider, its harness, its number. */
type Parts = { base: string; tight: string; variant: string; provider: string; harness: string; extra: [string, string, string, string] };

const harnessLabel = (harness: string, labelOf: LabelOf = () => undefined): string => LABELS.get(harness) ?? labelOf(harness) ?? harness;

/** True while the session's own report would name this run better than what the operator picked. */
export const nameOpen = ({ model }: Run): boolean => !model || ALIAS.test(model);

function partsOf(run: Run, labelOf?: LabelOf): Parts {
  const label = harnessLabel(run.harness, labelOf);
  const id = (nameOpen(run) && run.reported) || run.model || "";
  if (!id) return { base: `${label} default model`, tight: `${label} default`, variant: "", provider: "", harness: label, extra: ["", "", "", ""] };
  const [, alias] = ALIAS.exec(id) ?? [];
  const own = id.slice(id.lastIndexOf("/") + 1);
  const base = alias ? alias[0].toUpperCase() + alias.slice(1) : modelName(id);
  const tail = CLAUDE_TAIL.test(own) ? own.replace(CLAUDE_TAIL, "") : "";
  const wide = `${id} ${run.model ?? ""}`.includes("[1m]") ? "1M" : "";
  const variant = [tail.replace("[1m]", "").replace(/[^\w.]+/g, " ").trim(), wide].filter(Boolean).join(" ");
  const provider = id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "";
  return { base, tight: base, variant: variant && ` ${variant}`, provider: provider && ` from ${provider}`, harness: label, extra: ["", "", "", ""] };
}

const fullName = ({ base, extra }: Parts) => base + extra.join("");

/** Puts at `at`, for each run that still shares its name, what `add` finds different among those runs. */
function tellApart(runs: Parts[], at: number, add: (run: Parts, index: number) => string): void {
  const same = Map.groupBy(runs, (run) => fullName(run).toLowerCase());
  for (const group of same.values()) {
    const added = group.map(add);
    if (new Set(added).size > 1) group.forEach((run, index) => { run.extra[at] = added[index]; });
  }
}

/** The middle of a long model goes; what sets the run apart stays whole. */
function shortOf({ tight, extra }: Parts, max: number): string {
  const suffix = extra.join("");
  const room = Math.max(BASE_MIN, max - suffix.length);
  if (tight.length <= room) return tight + suffix;
  const head = Math.ceil((room - 1) / 2);
  return `${tight.slice(0, head).replace(/[\s._-]+$/, "")}…${tight.slice(tight.length - (room - 1 - head)).replace(/^[\s._-]+/, "")}${suffix}`;
}

/** A name per run, no two alike: the model, then only as much of the harness, the model's variant and a number as it takes. */
export function runNames(runs: Run[], labelOf?: LabelOf): RunName[] {
  const parts = runs.map((run) => partsOf(run, labelOf));
  tellApart(parts, 2, ({ harness }) => ` in ${harness}`);
  tellApart(parts, 0, ({ variant }) => variant);
  tellApart(parts, 1, ({ provider }) => provider);
  tellApart(parts, 3, (_run, index) => `, run ${index + 1}`);
  const names = parts.map(fullName);
  let shorts = names;
  for (let max = SHORT_MAX; max < Math.max(...names.map((name) => name.length)); max++) {
    const tried = parts.map((run, index) => (names[index].length > max ? shortOf(run, max) : names[index]));
    if (new Set(tried.map((name) => name.toLowerCase())).size === names.length) { shorts = tried; break; }
  }
  return names.map((name, index) => ({ name, ...(shorts[index] === name ? {} : { short: shorts[index] }) }));
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What would tell a reader which run wrote something, however it is spelled: "Opus 5.6", "opus-5-6" and "OPUS 5 6" are one. */
export function runWords(runs: (Run & RunName & { branch: string })[], labelOf?: LabelOf): RegExp[] {
  const plain = runs.flatMap(({ branch, harness, name, short }) => [branch, harnessLabel(harness, labelOf), name, short ?? ""]).filter((word) => word.length > 2);
  const models = runs.flatMap(({ model, reported }) => [model, reported]).filter((id): id is string => Boolean(id)).flatMap((id) => [id, id.replace(/^.*\/|^claude-/g, ""), modelName(id)]);
  const spelled = models.flatMap((id) => {
    const words = id.split(/[^A-Za-z0-9]+/).filter(Boolean);
    // One word without a number ("auto") may be anything in code, so only that exact word goes.
    return words.length > 1 || /\d/.test(id) ? [words.map(escaped).join("[\\s._/:,[-]*")] : [];
  });
  const longest = (words: string[]) => [...new Set(words)].sort((a, b) => b.length - a.length).join("|");
  const exact = longest([...plain, ...models.filter((id) => id.length > 2)].map(escaped));
  return [...(spelled.length ? [new RegExp(`(?<![A-Za-z0-9])(?:${longest(spelled)})(?![A-Za-z0-9])`, "gi")] : []), ...(exact ? [new RegExp(exact, "g")] : []), CLAUDE_VERSION];
}
