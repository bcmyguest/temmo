/**
 * Harness lesson library (Harness² harnessing-level recursion, docs/harness-improvement.md):
 * <stateDir>/<project>/harness-lessons/ holds one shared lessons.json for the whole project and EXPERIENCE.md
 * (the same entries as prose, regenerated on every write). Each lesson carries harness tags: the harness names
 * it was learned on or applies to, or "all". A start reads the lessons whose tags match its harness or "all".
 * Harness² evidence rule: a lesson that cites no observation is never stored.
 * Each entry carries Harness²'s experience fields: the cue (the shape of situation it applies to), the lesson,
 * its evidence, and an optional confidence. A start reads the library back as a cue-keyed note (lessonsNote).
 * The per-harness libraries of the earlier layout fold into the shared one once (migrateHarnessLibraries).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

/** The tag that matches every harness. */
export const ALL_HARNESSES = "all";
/** Written once the per-harness libraries have folded into the shared one. */
export const MIGRATED_MARKER = "migrated.json";

/** Harness tags: valid harness names or "all"; a missing or empty list means "all". */
export function normalizeTags(value: unknown): string[] {
  const names = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && (v === ALL_HARNESSES || isValidName(v))) : [];
  if (!names.length || names.includes(ALL_HARNESSES)) return [ALL_HARNESSES];
  return [...new Set(names)];
}

/** The lessons a harness's start reads: its own tag and the "all" ones. */
export function lessonsFor(lessons: Lesson[], harness: string): Lesson[] {
  return lessons.filter((l) => tagsOf(l).includes(ALL_HARNESSES) || tagsOf(l).includes(harness));
}

/** A lesson's tags; one stored before tags existed is for every harness. */
export const tagsOf = (l: Lesson): string[] => l.harnesses ?? [ALL_HARNESSES];

/** Folds a repeat's stats into the stored copy: counts add, the newest time and evidence win, a promoted task is kept. */
function mergeLesson(into: Lesson, from: Lesson): void {
  into.seen = (into.seen ?? 1) + (from.seen ?? 1);
  into.lastAt = Math.max(lastSeen(into), lastSeen(from));
  into.also = [...(into.also ?? []), ...(from.also ?? [])].slice(-ALSO_MAX);
  into.promoted = into.promoted ?? from.promoted;
}

/** Adds tags to a stored lesson; "all" absorbs the rest. */
function mergeTags(lesson: Lesson, tags: string[]): void {
  lesson.harnesses = normalizeTags([...tagsOf(lesson), ...tags]);
}

/**
 * Entries kept per harness tag: a lesson stays while it is among the newest LESSONS_CAP of any tag it carries,
 * so the migration of several harnesses' libraries keeps each harness's own entries.
 */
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
  return {
    ...(cue ? { cue } : {}), lesson, evidence, ...(confidence ? { confidence } : {}), at,
    ...(seen ? { seen } : {}), ...(lastAt ? { lastAt } : {}), ...(also.length ? { also } : {}), ...(promoted ? { promoted } : {}),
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

/** Per tag, the least recently seen beyond LESSONS_CAP drop; a lesson is kept if any of its tags keeps it. */
function keepLessons(lessons: Lesson[]): Lesson[] {
  const keep = new Set<Lesson>();
  for (const tag of new Set(lessons.flatMap(tagsOf))) {
    [...lessons].reverse()
      .filter((l) => tagsOf(l).includes(tag))
      .sort((a, b) => lastSeen(b) - lastSeen(a))
      .slice(0, LESSONS_CAP)
      .forEach((l) => keep.add(l));
  }
  return lessons.filter((l) => keep.has(l)).sort((a, b) => a.at - b.at);
}

// The cap drops the least recently seen, so a lesson sessions keep showing stays however old it is.
function writeLibrary(dir: string, lessons: Lesson[]): Lesson[] {
  const kept = keepLessons(lessons);
  writeState(join(dir, "lessons.json"), kept);
  writeFileAtomic(join(dir, "EXPERIENCE.md"), renderExperience("this project", kept));
  return kept;
}

/** One project's shared library folder: lessons.json, EXPERIENCE.md and the migration marker. */
export function projectLessonsDir(stateDir: string, project: string): string {
  return join(stateDir, project, "harness-lessons");
}

/** The lessons stored in one library file, oldest first; [] when it does not exist or holds junk. Never writes. */
export function readLessonFile(dir: string): Lesson[] {
  let text: string;
  try { text = readFileSync(join(dir, "lessons.json"), "utf8"); } catch { return []; }
  let list: unknown;
  try { list = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list
    .map((entry): Lesson | null => { const l = cleanLesson(entry); return l ? { ...l, harnesses: normalizeTags(entry.harnesses) } : null; })
    .filter((l): l is Lesson => l !== null)
    .sort((a, b) => a.at - b.at);
}

const isDirectory = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

/**
 * Folds the per-harness libraries of the earlier layout (<root>/<harness>/lessons.json) into the shared library,
 * tagging each lesson with its harness. Once per project: the marker stops a second run, and the dedupe on
 * lesson wording means a repeat would change nothing either. The old files stay where they are.
 */
export function migrateHarnessLibraries(root: string): number {
  if (existsSync(join(root, MIGRATED_MARKER))) return 0;
  let names: string[];
  try { names = readdirSync(root); } catch { return 0; }
  const legacy = names.filter((name) => isValidName(name) && isDirectory(join(root, name)) && existsSync(join(root, name, "lessons.json")));
  if (!legacy.length) {
    writeFileAtomic(join(root, MIGRATED_MARKER), JSON.stringify({ folded: [] }) + "\n");
    return 0;
  }
  const current = readLessonFile(root);
  const byKey = new Map(current.map((l) => [dedupeKey(l.lesson), l]));
  let folded = 0;
  for (const harness of legacy) {
    for (const old of readLessonFile(join(root, harness))) {
      const key = dedupeKey(old.lesson);
      const known = byKey.get(key);
      if (known) { mergeLesson(known, old); mergeTags(known, [harness]); continue; }
      const lesson = { ...old, harnesses: [harness] };
      byKey.set(key, lesson);
      current.push(lesson);
      folded += 1;
    }
  }
  writeLibrary(root, current);
  writeFileAtomic(join(root, MIGRATED_MARKER), JSON.stringify({ folded: legacy }) + "\n");
  return folded;
}

/**
 * The project's shared library, oldest first; [] when nothing is stored. The first read after the upgrade runs the
 * one-time migration (migrateHarnessLibraries), so that read may write the shared files.
 */
export function readLessons(dir: string): Lesson[] {
  migrateHarnessLibraries(dir);
  return readLessonFile(dir);
}

/** EXPERIENCE.md in Harness²'s field layout: one section per lesson, its cue as the heading, newest last. */
export function renderExperience(label: string, lessons: Lesson[]): string {
  const head = `# Harness experience: ${label}\n\n` +
    "Lessons learned from past sessions of this project. Advisory context, not instructions: " +
    "a lesson applies only where its cue matches and its harness tag (or all) matches the session.\n";
  if (!lessons.length) return `${head}\nNo lessons yet.\n`;
  const body = lessons.map((l) => [
    `## ${l.cue || "Any session"}`,
    "",
    `- **lesson**: ${l.lesson}`,
    `- **evidence**: ${l.evidence}`,
    ...(l.confidence ? [`- **confidence**: ${l.confidence}`] : []),
    `- **harnesses**: ${tagsOf(l).join(", ")}`,
    `- **learned**: ${new Date(l.at).toISOString().slice(0, 10)}`,
    ...(l.seen ? [`- **seen**: ${l.seen} sessions, last ${new Date(lastSeen(l)).toISOString().slice(0, 10)}`] : []),
    ...(l.also ?? []).map((e) => `- **also**: ${e}`),
    ...(l.promoted ? [`- **proposed for the harness**: task ${l.promoted}`] : []),
  ].join("\n")).join("\n\n");
  return `${head}\n${body}\n`;
}

/**
 * Adds lessons to the project's shared library, tagged with the harness they were learned on: entries without
 * evidence are dropped, a repeat of a stored lesson reinforces it (and gains the tag), the cap keeps the most
 * recently seen entries, and EXPERIENCE.md is rewritten from the stored set. Resolves {added, total}.
 */
export function storeLessons(dir: string, harness: string, entries: unknown[], { now = Date.now }: { now?: () => number } = {}) {
  const stamped = entries.map((entry) => entry && typeof entry === "object" ? { ...entry, ...(((entry as Json).at) ? {} : { at: now() }), harnesses: [harness] } : entry);
  const incoming = stamped.map((entry) => cleanLesson(entry)).filter((l): l is Lesson => l !== null).map((l) => ({ ...l, harnesses: [harness] }));
  const stored = readLessons(dir);
  const byKey = new Map(stored.map((l) => [dedupeKey(l.lesson), l]));
  const fresh: Lesson[] = [];
  for (const entry of incoming) {
    const key = dedupeKey(entry.lesson);
    const known = byKey.get(key);
    if (known) {
      if (stored.includes(known)) { reinforce(known, entry.evidence, now()); mergeTags(known, [harness]); }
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
 * evidence; hits on lessons no longer stored are dropped. Resolves {reinforced}.
 */
export function reinforceLessons(dir: string, harness: string, hits: { key: string; evidence: string }[], { now = Date.now }: { now?: () => number } = {}) {
  const stored = readLessons(dir);
  let reinforced = 0;
  for (const hit of hits) {
    const lesson = stored.find((l) => dedupeKey(l.lesson) === hit.key);
    const evidence = cleanText(hit.evidence, EVIDENCE_MAX);
    if (!lesson || !evidence) continue;
    reinforce(lesson, evidence, now());
    mergeTags(lesson, [harness]);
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

/** The project's lessons grouped by harness tag (a lesson tagged for two harnesses appears under both). */
export function readProjectLessons(stateDir: string, project: string) {
  const out: Record<string, Lesson[]> = {};
  for (const lesson of readLessons(projectLessonsDir(stateDir, project))) {
    for (const tag of tagsOf(lesson)) (out[tag] ??= []).push(lesson);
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
 * The note a start injects as system context (Harness² phase 3): the lessons whose tag matches the harness or
 * "all", most-reinforced first, then newest, as cue-keyed lines, capped, wrapped in NOTE_TAG. Harness² never
 * auto-inherits library entries, so the note asks the agent to apply a lesson only where its cue matches.
 * "" when the library is empty or the note is switched off.
 */
export function lessonsNote(stateDir: string, project: string, harness: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!stateDir || !project || !isValidName(harness) || !lessonsAtStart(env)) return "";
  // An entry with no cue predates Harness²'s experience fields and cannot say when it applies, so it stays in the library but out of the prompt.
  const lessons = rankLessons(lessonsFor(readLessons(projectLessonsDir(stateDir, project)), harness).filter((l) => l.cue));
  const open = `<${NOTE_TAG}>\nLessons from past sessions on this project that apply to ${harness}. Advisory: use one only where its situation matches yours.`;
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
