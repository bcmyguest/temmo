// Task fields as agents see them through the MCP and code surfaces.
import { ID_MAX, STATUSES, TASK_PRIORITIES, leftOut, openTasks, priorityOf, sortTasks, wholeNotes } from "../tasks.ts";
import {
  RESERVATION_GLOB_MAX, RESERVATION_MODES, RESERVATION_REASON_MAX, RESERVATION_TTL_MAX_MS, type Reservation, type ReservationMode, activeReservations,
} from "../reservations.ts";
import { mayWriteLine } from "../task-turn.ts";
import { assertPrCap } from "../factory-pr-cap.ts";
import { lineText } from "../task-now.ts";
import { IDENTITY } from "./schema.ts";
import type { SurfaceConfig, TaskView } from "./types.ts";

export const TASK_LIST_SCHEMA = {
  type: "object", required: ["session"], additionalProperties: false,
  properties: {
    status: { type: "string", enum: STATUSES }, query: { type: "string", maxLength: 200 },
    ids: { type: "array", maxItems: 50, items: { type: "string", maxLength: ID_MAX } },
    limit: { type: "integer", minimum: 1, maximum: 200 }, include_done: { type: "boolean" }, session: IDENTITY,
  },
};

export const TASK_UPDATE_SCHEMA = {
  type: "object", required: ["id", "session"], additionalProperties: false,
  properties: {
    id: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", maxLength: 40 },
    priority: { type: "string", enum: TASK_PRIORITIES },
    status: { type: "string", enum: STATUSES },
    title: { type: "string", minLength: 1, maxLength: 300 },
    detail: { type: "string", maxLength: 2000 },
    run: { type: "string", pattern: "^[a-z0-9]{6,32}$" },
    owner: { type: "string", pattern: "^[a-z0-9-]{1,24}#[a-f0-9]{16}$" },
    block_on: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", maxLength: 40 },
    progress: { type: "string", minLength: 1 },
    now: { type: "string", minLength: 1, maxLength: 500 },
    ask: { type: "string", minLength: 1, maxLength: 500 },
    options: { type: "array", maxItems: 6, items: { type: "string", minLength: 1, maxLength: 80 } },
    clear_question: { type: "boolean" },
    clear_owner: { type: "boolean" },
    create: { type: "boolean" },
    session: IDENTITY,
  },
};

export interface TaskUpdateArgs {
  id: string;
  status?: string;
  title?: string;
  detail?: string;
  run?: string;
  owner?: string;
  priority?: string;
  block_on?: string;
  ask?: string;
  options?: string[];
  clear_question?: boolean;
  clear_owner?: boolean;
  create?: boolean;
  progress?: string;
  now?: string;
}

export const RESERVE_PATHS_SCHEMA = {
  type: "object", required: ["glob", "mode", "reason", "session"], additionalProperties: false,
  properties: {
    glob: { type: "string", minLength: 1, maxLength: RESERVATION_GLOB_MAX },
    mode: { type: "string", enum: RESERVATION_MODES },
    reason: { type: "string", minLength: 1, maxLength: RESERVATION_REASON_MAX },
    ttl_minutes: { type: "integer", minimum: 1, maximum: RESERVATION_TTL_MAX_MS / 60_000 },
    session: IDENTITY,
  },
};

export const RELEASE_PATHS_SCHEMA = {
  type: "object", required: ["id", "session"], additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 }, session: IDENTITY },
};

export interface ReserveArgs { glob: string; mode: ReservationMode; reason: string; ttl_minutes?: number }

const reservationView = (r: Reservation) => ({ id: r.id, glob: r.glob, mode: r.mode, reason: r.reason, expires: new Date(r.expiresAt).toISOString() });

/** Reserves a path glob for the caller's session; refused with the holder and reason of a conflicting reservation. */
export async function reservePaths(cfg: SurfaceConfig, args: ReserveArgs, env: NodeJS.ProcessEnv) {
  const ttlMs = args.ttl_minutes === undefined ? undefined : args.ttl_minutes * 60_000;
  const reservation = await openTasks(cfg.project, env).reserve({ glob: args.glob, mode: args.mode, holder: `${cfg.peer}#${cfg.session}`, reason: args.reason, ttlMs });
  return { reservation: reservationView(reservation) };
}

/** Releases one of the caller's reservations. */
export async function releasePaths(cfg: SurfaceConfig, args: { id: string }, env: NodeJS.ProcessEnv) {
  return openTasks(cfg.project, env).release(args.id, `${cfg.peer}#${cfg.session}`);
}

/** A building task's active reservations, held by its owner; other tasks get no field. */
const heldBy = (task: TaskView, reservations: Reservation[], now: number) => {
  if (task.status !== "building") return {};
  const mine = activeReservations(reservations, now).filter((r) => r.holder === task.owner);
  return mine.length ? { reservations: mine.map(reservationView) } : {};
};

export function taskView(task: TaskView) {
  return {
    id: task.id, title: task.title, priority: priorityOf(task), status: task.status, ...(task.detail ? { detail: task.detail } : {}),
    ...(task.owner ? { owner: task.owner } : {}), ...(task.run ? { run: task.run } : {}), blockers: task.blockers,
    last: wholeNotes(task.progress).at(-1) ?? null,
    ...(task.question ? { question: task.question } : {}),
    ...(task.review ? { review: task.review } : {}),
  };
}

export const LIST_LIMIT = 30;
export const ROW_NOTE = 160;

const openQuestion = (task: TaskView): string | null => {
  const question = task.question as { text?: string; answer?: unknown } | undefined;
  return question && !question.answer ? String(question.text ?? "") : null;
};

export interface TaskListArgs { status?: string; query?: string; ids?: string[]; limit?: number; include_done?: boolean }

/** A search over the store: compact rows, done tasks only when asked; ids returns those tasks in full. */
export function listTasks(all: TaskView[], args: TaskListArgs, reservations: Reservation[] = [], now: number = Date.now()) {
  const ids = args.ids ?? [];
  if (ids.length) return { tasks: all.filter((task) => ids.includes(task.id)).map((task) => ({ ...taskView(task), ...heldBy(task, reservations, now) })) };
  const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const text = (task: TaskView) => `${task.id} ${task.title} ${task.detail ?? ""}`.toLowerCase();
  const hits = sortTasks(all).filter((task) => (args.status ? task.status === args.status : args.include_done || task.status !== "done"))
    .filter((task) => words.every((word) => text(task).includes(word)));
  const limit = args.limit ?? LIST_LIMIT;
  return {
    tasks: hits.slice(0, limit).map((task) => ({
      id: task.id, title: task.title, priority: priorityOf(task), status: task.status, ...(task.owner ? { owner: task.owner } : {}),
      ...(task.run ? { run: task.run } : {}), blockers: task.blockers, last: String(wholeNotes(task.progress).at(-1)?.text ?? "").slice(0, ROW_NOTE) || null,
      ...(openQuestion(task) ? { asks: openQuestion(task) } : {}), ...(task.review ? { review: true } : {}),
      ...heldBy(task, reservations, now),
    })),
    total: hits.length,
  };
}

// One task update: patch fields, block_on, and an optional progress note; the note's clipping comes back as a note.
export async function updateTask(cfg: SurfaceConfig, args: TaskUpdateArgs, env: NodeJS.ProcessEnv) {
  const backend = openTasks(cfg.project, env);
  const patch: Record<string, unknown> = {};
  const caller = `${cfg.peer}#${cfg.session}`;
  // owner=you with status=building is a claim: one store write that refuses a task another owner holds (lib/tasks.ts claimTask).
  // It goes first in the patch, so a refused claim writes nothing else.
  const claim = args.owner === caller && args.status === "building";
  // create adds the task in the same write, before the claim and the other fields; an existing id refuses it.
  if (args.create) patch.create = { title: args.title ?? args.id };
  if (claim) patch.claim = caller;
  for (const key of ["status", "title", "detail", "run", "owner", "priority"] as const) if (args[key] !== undefined && !(claim && (key === "owner" || key === "status"))) patch[key] = args[key];
  if (args.owner !== undefined && args.clear_owner) throw new Error("owner and clear_owner cannot be combined");
  if (args.clear_owner) patch.owner = null;
  if (args.block_on !== undefined) patch.block = args.block_on;
  if (args.ask !== undefined && args.clear_question) throw new Error("ask and clear_question cannot be combined");
  if (args.options !== undefined && args.ask === undefined) throw new Error("options need ask");
  if (args.ask !== undefined) patch.ask = { text: args.ask, options: args.options, by: `${cfg.peer}#${cfg.session}` };
  if (args.clear_question) patch.ask = null;
  // The changes and the progress note are one store transaction: all of them are validated, or none is written.
  if (args.progress !== undefined) patch.progress = { by: `${cfg.peer}#${cfg.session}`, text: args.progress };
  if (args.status === "building") assertPrCap(cfg, backend.list().find((task) => task.id === args.id), args.id, patch);
  if (args.now !== undefined) {
    const task = args.create ? {} : backend.get(args.id);
    if (!claim && !mayWriteLine(cfg, args.owner ? { ...task, owner: args.owner } : task, caller)) throw new Error(`only the owner of ${args.id}, its reviewer or the operator says what happens on it now`);
    if (!lineText(args.now)) throw new Error("now needs one line of text");
    // A line alone skips the store write when it repeats the last one.
    if (Object.keys(patch).length) patch.now = { by: caller, text: args.now };
    else await backend.now(args.id, { kind: "line", by: caller, text: args.now });
  }
  if (Object.keys(patch).length) await backend.update(args.id, patch, Date.now());
  const missing = args.progress === undefined ? "" : leftOut(args.progress);
  return { task: taskView(backend.get(args.id)), ...(missing ? { notes: [`progress: ${missing}`] } : {}) };
}
