// GET /api/factory-home?project=<id>: the Factory page's sections for one project (lib/factory-home.ts). Reads the task store only.
import { factoryHome } from "../../lib/factory-home.ts";
import { factorySwitch } from "../../lib/factory-switch.ts";
// oxlint-disable-next-line typescript/no-explicit-any -- the project record and its task store come from ui.ts
type Json = any;

export type FactoryHomeDeps = {
  caller(request: Request): Json;
  projects: Map<string, { cfg: Json; tasks?: { list(): Json[] } }>;
  hosted: boolean;
  now(): number;
  // Whether the operator has ever set the project's factory switch (lib/factory-switch.ts).
  started?(cfg: Json): boolean;
};

function failed(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

/** The Factory page's data for the project the URL names; 403 hosted, 404 for an unknown project. */
export function factoryHomeApi(request: Request, { caller, projects, hosted, now, started = cfg => factorySwitch(cfg) !== undefined }: FactoryHomeDeps): Response {
  try {
    caller(request);
    if (hosted) return failed(403, "The factory is unavailable in hosted mode");
    const project = projects.get(new URL(request.url).searchParams.get("project") ?? "");
    if (!project) return failed(404, "Unknown project");
    const sections = factoryHome({ tasks: project.tasks ? project.tasks.list() : [], now: now() });
    return Response.json({ ...sections, started: started(project.cfg) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err: Json) {
    return failed(err.status || 400, err.message);
  }
}
