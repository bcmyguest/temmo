// Runs the thread-watch timer in the UI process: each check reads a project's state from the UI's own stream, so the rules are the UI's.
import { join } from "node:path";
import { stateDir } from "../../lib/config.ts";
import { createPush, threadNotice } from "./push.ts";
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
    const res: Response = await instance.events(new Request(`http://ui.invalid/api/events?${new URLSearchParams({ project, view: "sessions" })}`, { signal: controller.signal }));
    if (!res.ok || !res.body) throw new Error(`no state for ${project}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`no state for ${project}`);
      text += decoder.decode(value, { stream: true });
      for (const frame of text.split("\n\n")) {
        const line = frame.split("\n").find(item => item.startsWith("data: "));
        const event = line ? JSON.parse(line.slice(6)) : null;
        if (event?.type === "STATE_SNAPSHOT") { controller.abort(); return event.snapshot; }
      }
      text = text.slice(text.lastIndexOf("\n\n") + 2);
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Starts the watch timer for the UI instance; returns stop. A hosted instance has no state stream to read, so it starts nothing. */
export function startThreadWatchBoot(instance: Json, env: NodeJS.ProcessEnv = process.env): () => void {
  if (typeof instance?.events !== "function") return () => {};
  const dir = stateDir(env);
  // The same push directory and VAPID subject as the UI instance (ui.ts ui()), so both read one set of keys.
  const push = createPush({ dir: join(dir, "push"), subject: env.TEMMO_UI_ORIGIN || "mailto:temmo@localhost.invalid" });
  return startThreadWatch({
    file: watchFile(dir),
    snapshotOf: project => snapshotFrom(instance, project),
    sent: push.sent,
    notify: async (key, project, row, verdict) => { await push.notify(key, threadNotice({ project, thread: row.id, title: row.title, word: verdict.word })); },
  });
}
