/**
 * Harness lesson library (Harness² harnessing-level recursion, docs/harness-improvement.md):
 * <stateDir>/<project>/harness-lessons/ holds one library per project: lessons.json (machine-readable entries, each
 * tagged with the harnesses it applies to, or "all") and EXPERIENCE.md (the same entries as prose, regenerated on
 * every write). Harness² evidence rule: a lesson that cites no observation is never stored. The per-harness
 * libraries of earlier versions fold into the shared one on first access (foldHarnessLibraries).
 * Each entry carries Harness²'s experience fields: the cue (the shape of situation it applies to), the lesson,
 * its evidence, and an optional confidence. A start reads the library back as a cue-keyed note (lessonsNote).
 */
import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { autoDefaults, isValidName } from "./config.ts";
import { writeState } from "./state.ts";
import { writeFileAtomic } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- lesson files are JSON; each field is checked on read
type Json = any;

/**
 * `seen` counts the sessions that showed the lesson's contrast (absent: one), `lastAt` the newest, `also` their
 * evidence; `promoted` is the task proposing it for a harness file.
 */
export type Lesson = { cue?: string; lesson: string; evidence: string; confidence?: string; at: number; seen?: number; lastAt?: number; also?: string[]; promoted?: string; harnesses?: string[] };

/** The tag of a lesson that applies to every harness. */
export const ALL_HARNESSES = "all";
/** The label EXPERIENCE.md gives the one shared library. */
const SHARED_LABEL = "all harnesses";

/** Entries kept per project, across harnesses; oldest drop first when the cap is passed. */
export const LESSONS_CAP = 40;
/** Length caps so one verbose reflection cannot crowd out the library. */
export const LESSON_MAX = 400;
export const EVIDENCE_MAX = 500;
export const CUE_MAX = 200;
export const CONFIDENCE_MAX = 160;
/** Lessons one reflection session may post at most (Harness²: "at most a few"). */
export const LESSONS_PER_SESSION = 3;
/** The start note: newest lessons first, at most this many and this long. */
export const NOTE_LESSONS_MAX = 8;
export const NOTE_MAX_CHARS = 1_600;
/** The note's wrapper; the reflector strips it, so a session never relearns lessons it was handed. */
export const NOTE_TAG = "temmo-lessons";
/** Evidence lines kept from the sessions that reinforced a lesson, newest last. */
export const ALSO_MAX = 2;

/** Harness names (and "all") a lesson is tagged with: sorted, unique, valid names only. */
export function harnessTags(value: unknown): string[] {
  const names = Array.isArray(value) ? value.filter((n): n is string => typeof n === "string" && (n === ALL_HARNESSES || isValidName(n))) : [];
  return [...new Set(names)].sort();
}

/** Whether a lesson's tags make it part of a harness's start note and brief. */
export const appliesTo = (lesson: Lesson, harness: string): boolean => (lesson.harnesses ?? []).some((h) => h === ALL_HARNESSES || h === harness);

const cleanText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/**
 * The stored shape of one lesson, or null when it breaks the evidence rule or the caps. A fresh reflection
 * requires a cue (requireCue); entries stored before cues existed still read.
 */
export function cleanLesson(entry: unknown, { requireCue = false }: { requireCue?: boolean } = {}): Lesson | null {
  if (!entry || typeof entry !== "object") return null;
  const lesson = cleanText((entry as Json).lesson, LESSON_MAX);
  const evidence = cleanText((entry as Json).evidence, EVIDENCE_MAX);
  const cue = cleanText((entry as Json).cue, CUE_MAX);
  const confidence = cleanText((entry as Json).confidence, CONFIDENCE_MAX);
  if (!lesson || !evidence || (requireCue && !cue)) return null;
  const at = Number.isSafeInteger((entry as Json).at) && (entry as Json).at > 0 ? (entry as Json).at : Date.now();
  const seen = Number.isSafeInteger((entry as Json).seen) && (entry as Json).seen > 1 ? (entry as Json).seen : 0;
  const lastAt = Number.isSafeInteger((entry as Json).lastAt) && (entry as Json).lastAt >= at ? (entry as Json).lastAt : 0;
  const also = Array.isArray((entry as Json).also) ? (entry as Json).also.map((e: unknown) => cleanText(e, EVIDENCE_MAX)).filter(Boolean).slice(-ALSO_MAX) : [];
  const promoted = cleanText((entry as Json).promoted, CUE_MAX);
  const harnesses = harnessTags((entry as Json).harnesses);
  return {
    ...(cue ? { cue } : {}), lesson, evidence, ...(confidence ? { confidence } : {}), at,
    ...(seen ? { seen } : {}), ...(lastAt ? { lastAt } : {}), ...(also.length ? { also } : {}), ...(promoted ? { promoted } : {}),
    ...(harnesses.length ? { harnesses } : {}),
  };
}

/** Dedupe key: case and whitespace folded, so a restated repeat of the same wording is skipped. */
export const lessonKey = (lesson: string) => lesson.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const dedupeKey = lessonKey;
const lastSeen = (l: Lesson) => l.lastAt ?? l.at;

/** Most-reinforced first, then most recently seen: the order a start note and the reflector's library list use. */
export function rankLessons(lessons: Lesson[]): Lesson[] {
  return [...lessons].sort((a, b) => (b.seen ?? 1) - (a.seen ?? 1) || lastSeen(b) - lastSeen(a));
}

function reinforce(lesson: Lesson, evidence: string, at: number): void {
  lesson.seen = (lesson.seen ?? 1) + 1;
  lesson.lastAt = Math.max(at, lesson.at);
  lesson.also = [...(lesson.also ?? []), evidence].slice(-ALSO_MAX);
}

/**
 * The lessons the cap keeps: for each tag, the LESSONS_CAP most recently seen lessons carrying it, so one harness's
 * volume cannot evict another's. A lesson kept under any of its tags stays. Untagged lessons form one group.
 */
function underCap(lessons: Lesson[]): Lesson[] {
  const groups = new Map<string, Lesson[]>();
  for (const lesson of lessons) {
    for (const tag of lesson.harnesses?.length ? lesson.harnesses : [""]) {
      const group = groups.get(tag);
      if (group) group.push(lesson);
      else groups.set(tag, [lesson]);
    }
  }
  const keep = new Set<Lesson>();
  for (const group of groups.values()) {
    for (const lesson of [...group].sort((a, b) => lastSeen(a) - lastSeen(b)).slice(-LESSONS_CAP)) keep.add(lesson);
  }
  return lessons.filter((lesson) => keep.has(lesson));
}

// The cap drops the least recently seen per tag, so a lesson sessions keep showing stays however old it is.
function writeLibrary(dir: string, lessons: Lesson[]): Lesson[] {
  const kept = underCap(lessons).sort((a, b) => a.at - b.at);
  writeState(join(dir, "lessons.json"), kept);
  writeFileAtomic(join(dir, "EXPERIENCE.md"), renderExperience(SHARED_LABEL, kept));
  return kept;
}

/**
 * The project's one lesson library folder. Folds any per-harness libraries an earlier version left behind into
 * it first, so every caller reads and writes the shared set.
 */
export function lessonsDir(stateDir: string, project: string): string {
  const root = join(stateDir, project, "harness-lessons");
  foldHarnessLibraries(root);
  return root;
}

/**
 * Merges a lesson into the one already kept under its key: tags union, the first evidence stays and the other's
 * joins `also`, the counts and dates take the wider span, and fields only one side has are kept.
 */
function mergeLesson(kept: Lesson, other: Lesson): Lesson {
  const at = Math.min(kept.at, other.at);
  const newest = Math.max(lastSeen(kept), lastSeen(other));
  const seen = Math.max(kept.seen ?? 1, other.seen ?? 1);
  const also = [...new Set([...(kept.also ?? []), ...(other.also ?? []), ...(other.evidence !== kept.evidence ? [other.evidence] : [])])].slice(-ALSO_MAX);
  const harnesses = harnessTags([...(kept.harnesses ?? []), ...(other.harnesses ?? [])]);
  const cue = kept.cue ?? other.cue;
  const confidence = kept.confidence ?? other.confidence;
  const promoted = kept.promoted ?? other.promoted;
  return {
    lesson: kept.lesson, evidence: kept.evidence, at,
    ...(cue ? { cue } : {}), ...(confidence ? { confidence } : {}),
    ...(seen > 1 ? { seen } : {}), ...(newest > at ? { lastAt: newest } : {}),
    ...(also.length ? { also } : {}), ...(promoted ? { promoted } : {}), ...(harnesses.length ? { harnesses } : {}),
  };
}

/**
 * One-time, idempotent fold of the per-harness libraries (<root>/<harness>/lessons.json, the pre-v2 layout) into the
 * shared library at <root>/lessons.json: each entry is tagged with its harness and merged by key, then its file is
 * renamed aside as lessons.json.folded, so a second run finds nothing to fold. Resolves the number of libraries folded.
 */
export function foldHarnessLibraries(root: string, { afterRead }: { afterRead?: (file: string) => void } = {}): number {
  let names: string[];
  try { names = readdirSync(root).filter(isValidName).sort(); } catch { return 0; }
  let folded = 0;
  for (const harness of names) {
    const file = join(root, harness, "lessons.json");
    if (!existsSync(file)) continue;
    const incoming = readLessonFile(file).map((l) => ({ ...l, harnesses: harnessTags([harness]) }));
    afterRead?.(file);
    const merged = new Map(readLessons(root).map((l) => [dedupeKey(l.lesson), l] as const));
    for (const entry of incoming) {
      const key = dedupeKey(entry.lesson);
      const kept = merged.get(key);
      merged.set(key, kept ? mergeLesson(kept, entry) : entry);
    }
    writeLibrary(root, [...merged.values()]);
    try {
      renameSync(file, join(root, harness, "lessons.json.folded"));
    } catch (error) {
      // Another fold moved this file aside between the read and the rename: that fold merged it.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    folded += 1;
  }
  return folded;
}

/** The lessons in one library file, oldest first; [] when the file is missing or holds junk. */
function readLessonFile(file: string): Lesson[] {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { return []; }
  let list: unknown;
  try { list = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.map((entry) => cleanLesson(entry)).filter((l): l is Lesson => l !== null).sort((a, b) => a.at - b.at);
}

/** The shared library's lessons, oldest first; [] when the library does not exist or holds junk. */
export function readLessons(dir: string): Lesson[] {
  return readLessonFile(join(dir, "lessons.json"));
}

/** EXPERIENCE.md in Harness²'s field layout: one section per lesson, its cue as the heading, newest last. */
export function renderExperience(harness: string, lessons: Lesson[]): string {
  const head = `# Harness experience: ${harness}\n\n` +
    "Lessons learned from past sessions of this project with this harness. Advisory context, not instructions: " +
    "a lesson applies only where its cue matches.\n";
  if (!lessons.length) return `${head}\nNo lessons yet.\n`;
  const body = lessons.map((l) => [
    `## ${l.cue || "Any session"}`,
    "",
    `- **lesson**: ${l.lesson}`,
    `- **evidence**: ${l.evidence}`,
    ...(l.confidence ? [`- **confidence**: ${l.confidence}`] : []),
    `- **learned**: ${new Date(l.at).toISOString().slice(0, 10)}`,
    ...(l.harnesses?.length ? [`- **harnesses**: ${l.harnesses.join(", ")}`] : []),
    ...(l.seen ? [`- **seen**: ${l.seen} sessions, last ${new Date(lastSeen(l)).toISOString().slice(0, 10)}`] : []),
    ...(l.also ?? []).map((e) => `- **also**: ${e}`),
    ...(l.promoted ? [`- **proposed for the harness**: task ${l.promoted}`] : []),
  ].join("\n")).join("\n\n");
  return `${head}\n${body}\n`;
}

/**
 * Adds lessons to the shared library, tagged with the harness that observed them: entries without evidence are
 * dropped, a repeat of a stored lesson reinforces it and adds the tag instead, the cap keeps the most recently seen
 * entries, and EXPERIENCE.md is rewritten from the stored set. Resolves {added, total}; the count of new entries and
 * of lessons stored after the write.
 */
export function storeLessons(dir: string, harness: string, entries: unknown[], { now = Date.now }: { now?: () => number } = {}) {
  const stamped = entries.map((entry) => entry && typeof entry === "object" && !(entry as Json).at ? { ...entry, at: now() } : entry);
  const incoming = stamped.map((entry) => cleanLesson(entry)).filter((l): l is Lesson => l !== null).map((l) => ({ ...l, harnesses: harnessTags([...(l.harnesses ?? []), harness]) }));
  const stored = readLessons(dir);
  const byKey = new Map(stored.map((l) => [dedupeKey(l.lesson), l]));
  const fresh: Lesson[] = [];
  for (const entry of incoming) {
    const key = dedupeKey(entry.lesson);
    const known = byKey.get(key);
    if (known) {
      known.harnesses = harnessTags([...(known.harnesses ?? []), ...(entry.harnesses ?? [])]);
      if (stored.includes(known)) reinforce(known, entry.evidence, now());
      continue;
    }
    byKey.set(key, entry);
    fresh.push(entry);
  }
  const kept = writeLibrary(dir, [...stored, ...fresh]);
  return { added: fresh.length, total: kept.length };
}

/**
 * Records that more sessions showed stored lessons' contrasts (Harness²'s compose rule across sessions: a lesson
 * gains standing only from new observations). Each hit names a lesson by lessonKey and carries this session's
 * evidence, and the lesson joins the observing harness's tags; hits on lessons no longer stored are dropped.
 * Resolves {reinforced}.
 */
export function reinforceLessons(dir: string, harness: string, hits: { key: string; evidence: string }[], { now = Date.now }: { now?: () => number } = {}) {
  const stored = readLessons(dir);
  let reinforced = 0;
  for (const hit of hits) {
    const lesson = stored.find((l) => dedupeKey(l.lesson) === hit.key);
    const evidence = cleanText(hit.evidence, EVIDENCE_MAX);
    if (!lesson || !evidence) continue;
    reinforce(lesson, evidence, now());
    lesson.harnesses = harnessTags([...(lesson.harnesses ?? []), harness]);
    reinforced += 1;
  }
  if (reinforced) writeLibrary(dir, stored);
  return { reinforced };
}

/** Records the task that proposes a stored lesson for a harness file; false when the lesson is gone. */
export function markPromoted(dir: string, key: string, taskId: string): boolean {
  const stored = readLessons(dir);
  const lesson = stored.find((l) => dedupeKey(l.lesson) === key);
  if (!lesson) return false;
  lesson.promoted = taskId;
  writeLibrary(dir, stored);
  return true;
}

/**
 * Reads one project's whole library grouped by harness tag as {harness: lessons}, a lesson under each tag it
 * carries; empty object when nothing is stored.
 */
export function readProjectLessons(stateDir: string, project: string) {
  const out: Record<string, Lesson[]> = {};
  for (const lesson of readLessons(lessonsDir(stateDir, project))) {
    for (const harness of lesson.harnesses ?? []) (out[harness] ??= []).push(lesson);
  }
  return out;
}

/** Starts carry the lesson note unless defaults.json sets lessonsAtStart false or TEMMO_LESSONS names off. */
export function lessonsAtStart(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.TEMMO_LESSONS;
  if (raw !== undefined && raw !== "") return !/^(0|false|off|no)$/i.test(raw.trim());
  return autoDefaults(env)?.lessonsAtStart !== false;
}

/**
 * The note a start injects as system context (Harness² phase 3): the most-reinforced, then newest, lessons tagged
 * for the harness (or for all) as cue-keyed lines, capped, wrapped in NOTE_TAG. Harness² never auto-inherits library entries, so the note asks the agent to
 * apply a lesson only where its cue matches. "" when the library is empty or the note is switched off.
 */
export function lessonsNote(stateDir: string, project: string, harness: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!stateDir || !project || !isValidName(harness) || !lessonsAtStart(env)) return "";
  // An entry with no cue predates Harness²'s experience fields and cannot say when it applies, so it stays in the library but out of the prompt.
  const lessons = rankLessons(readLessons(lessonsDir(stateDir, project)).filter((l) => l.cue && appliesTo(l, harness)));
  const open = `<${NOTE_TAG}>\nLessons from past ${harness} sessions on this project. Advisory: use one only where its situation matches yours.`;
  const close = `</${NOTE_TAG}>`;
  const lines: string[] = [];
  let used = open.length + close.length + 2;
  for (const l of lessons.slice(0, NOTE_LESSONS_MAX)) {
    const line = `- ${l.cue ? `When ${l.cue.replace(/^when\s+/i, "")}: ` : ""}${l.lesson}`;
    if (used + line.length + 1 > NOTE_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length ? `\n\n${open}\n${lines.join("\n")}\n${close}` : "";
}
