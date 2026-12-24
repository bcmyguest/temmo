// Recovers a failed or silent session: what of its sandbox is saved on this machine, Check again, and Continue, which
// starts a new session from the saved work (runner/continue.ts).
import { savedSummary } from "../../lib/saved-work.ts";
import { runnerSocket } from "../../runner/control.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records and runner answers are JSON
type Json = any;

// Longer than the runner's one-minute model probe.
const CHECK_TIMEOUT_MS = 90_000;
// A continue may save once more, then create a sandbox.
const CONTINUE_TIMEOUT_MS = 300_000;
const CONTINUE_PROMPT = "Continue this work from where it stopped.";

type Recovery = {
  target: string;
  /** The runner's record of the session, open or ended. */
  record: Json;
  env: NodeJS.ProcessEnv;
  runner: Json;
  reject: (status: number, message: string) => never;
  succeed?: (from: string, session: string) => Promise<void>;
};

/** What a failed or offline sandboxed session has saved, for its notice; {} for any other session. */
export function savedView(record: Json, offline: boolean): Json {
  if (!record || record.place !== "openshell" || record.builder || record.patternRun) return {};
  if (!offline && (record.status === "running" || !["error", "interrupted"].includes(record.lastReport?.outcome))) return {};
  const { saved, saveFailed } = record;
  return { savedWork: {
    ...(saved ? { text: savedSummary(saved), at: saved.at } : {}),
    ...(saveFailed ? { failed: String(saveFailed.reason).slice(0, 300) } : {}),
  } };
}

/** Runs Check again or Continue on a session and answers with the HTTP status and body for the page. */
export async function recoverSession(action: string, { target, record, env, runner, reject, succeed }: Recovery): Promise<[number, Json]> {
  const unavailable = () => reject(503, "The session runner is unavailable");
  const socket = runnerSocket(env);
  if (action === "check") {
    if (!record || record.status === "ended") reject(404, "Select a session the runner holds");
    const result = await runner({ socket, timeoutMs: CHECK_TIMEOUT_MS }).check(target).catch(unavailable);
    if (result.status !== 200) reject(result.status ?? 502, result.body?.error || "The runner refused the check");
    return [200, { ...result.body, status: result.body.status === "online" ? "Online" : "Still offline" }];
  }
  if (!record) reject(404, "Select a session the runner started");
  const result = await runner({ socket, timeoutMs: CONTINUE_TIMEOUT_MS })
    .start({ project: record.project, harness: record.harness, prompt: CONTINUE_PROMPT, place: "openshell", continue: target, system: false, ...(record.model ? { model: record.model } : {}) })
    .catch(unavailable);
  // At a harness or model limit the runner queues the start.
  if (result.status === 202) return [202, result.body];
  if (result.status !== 201) reject(result.status ?? 502, result.body?.error || "The runner refused the start");
  await succeed?.(target, result.body.session);
  return [201, result.body];
}
