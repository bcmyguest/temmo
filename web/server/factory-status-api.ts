// GET /api/factory-status?project=<id>: that project's factory state, runs in flight and today, window and ceiling (lib/factory-status.ts).
// oxlint-disable-next-line typescript/no-explicit-any -- the project record comes from ui.ts
type Json = any;

export type FactoryStatusDeps = {
  caller(request: Request): Json;
  projects: Map<string, { cfg: Json }>;
  hosted: boolean;
  sheetStatus(cfg: Json): Promise<Json>;
};

function json(status: number, value: Json) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

/** The factory sheet's status for the project the URL names; 403 hosted, 404 for an unknown project. */
export async function factoryStatusApi(request: Request, { caller, projects, hosted, sheetStatus }: FactoryStatusDeps) {
  try {
    caller(request);
    if (hosted) reject(403, "The factory is unavailable in hosted mode");
    const project = projects.get(new URL(request.url).searchParams.get("project") ?? "");
    if (!project) reject(404, "Unknown project");
    return json(200, { factory: await sheetStatus(project.cfg) });
  } catch (err: Json) {
    return json(err.status || 400, { error: err.message });
  }
}
