// Runs the thread-watch timer in the UI process: each check reads a project's state from the UI's own stream, so the rules are the UI's.
import { stateDir } from "../../lib/config.ts";
import { ownRequest } from "./auth.ts";
import { threadNotice } from "./push.ts";
import { startThreadWatch, watchFile } from "./thread-watch.ts";

const SNAPSHOT_MS = 15_000;

// oxlint-disable-next-line typescript/no-explicit-any -- the UI instance and its state frames are JSON
type Json = any;

/** The newest state snapshot of a project, read from the UI's state stream, which is closed once it arrives. */
export async function snapshotFrom(instance: Json, project: string): Promise<Json> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SNAPSHOT_MS);
  timer.unref?.();
  try {
    const res: Response = await instance.events(ownRequest(`http://ui.invalid/api/events?${new URLSearchParams({ project, view: "sessions" })}`, { signal: controller.signal }));
    if (!res.ok || !res.body) throw new Error(`no state for ${project}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`no state for ${project}`);
      text += decoder.decode(value, { stream: true });
      const frames = text.split("\n\n");
      // The last piece is a frame still arriving, or nothing.
      text = frames.pop() ?? "";
      for (const frame of frames) {
        const line = frame.split("\n").find(item => item.startsWith("data: "));
        const event = line ? JSON.parse(line.slice(6)) : null;
        if (event?.type === "STATE_SNAPSHOT") { controller.abort(); return event.snapshot; }
      }
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Starts the watch timer for the UI instance; returns stop. An instance that sends no pushes, as hosted mode's, starts nothing. */
export function startThreadWatchBoot(instance: Json, options: { interval?: number; now?: () => number } = {}): () => void {
  if (instance?.hosted || !instance?.notifier) return () => {};
  return startThreadWatch({
    ...options,
    file: watchFile(stateDir(instance.env)),
    snapshotOf: project => snapshotFrom(instance, project),
    sentAt: instance.notifier.sentAt,
    notify: async (key, project, row, verdict) => { await instance.notifier.notify(key, threadNotice({ project, thread: row.id, title: row.title, word: verdict.word })); },
  });
}
