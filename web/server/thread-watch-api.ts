// GET /api/thread-watch lists a project's watched threads; POST asks for one thread's watch or cancels it.
import { isValidName, stateDir } from "../../lib/config.ts";
import { THREAD_ID } from "../../lib/threads.ts";
import { assertSameOrigin } from "./ui.ts";
import { readWatches, setWatch, watchFile } from "./thread-watch.ts";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The watch route: GET {threads} for ?project=, POST {project, thread, watch} sets or cancels one; same-origin POST only. */
export async function threadWatchApi(request: Request, env: NodeJS.ProcessEnv = process.env): Promise<Response> {
  const file = watchFile(stateDir(env));
  try {
    if (request.method === "GET") {
      const project = new URL(request.url).searchParams.get("project") || "";
      if (!isValidName(project)) return json(400, { error: "project is required" });
      return json(200, { threads: Object.keys(readWatches(file)[project] || {}) });
    }
    if (request.method !== "POST") return json(405, { error: "GET or POST only" });
    assertSameOrigin(request, env.TEMMO_UI_ORIGIN || "");
    const body = await request.json().catch(() => ({})) as { project?: unknown; thread?: unknown; watch?: unknown };
    const project = typeof body.project === "string" ? body.project : "";
    const thread = typeof body.thread === "string" ? body.thread : "";
    if (!isValidName(project) || !THREAD_ID.test(thread) || typeof body.watch !== "boolean") return json(400, { error: "project, thread and watch are required" });
    return json(200, { watching: setWatch(file, project, thread, body.watch, Date.now()) });
  } catch (error) {
    const failed = error as { status?: number; message?: string };
    return json(failed.status || 400, { error: failed.message || "Bad request" });
  }
}
