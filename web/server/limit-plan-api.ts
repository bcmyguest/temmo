// POST /api/limit-plan cancels the wait-for-reset plan of one session: the composer's strip calls it, and the plan
// comes off every card that holds it (lib/limit-plan.ts), so the runner sends no continuation message.
import { SESSION_LABEL, isValidName, stateDir } from "../../lib/config.ts";
import { cancelPlansFor } from "../../lib/limit-plan.ts";
import { assertSameOrigin } from "./ui.ts";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The cancel endpoint: same-origin POST only; {project, target} names one session; busy locks answer 409, and the answer lists the card ids it canceled. */
export async function limitPlanApi(request: Request, env: NodeJS.ProcessEnv = process.env): Promise<Response> {
  if (request.method !== "POST") return json(405, { error: "POST only" });
  try {
    assertSameOrigin(request, env.TEMMO_UI_ORIGIN || "");
    const body = await request.json().catch(() => ({})) as { project?: unknown; target?: unknown };
    const project = typeof body.project === "string" ? body.project : "";
    const target = typeof body.target === "string" ? body.target : "";
    const session = target.split("#")[1] || "";
    if (!isValidName(project) || !SESSION_LABEL.test(session)) return json(400, { error: "project and target are required" });
    const { removed, busy } = await cancelPlansFor({ stateDir: stateDir(env), project }, target);
    if (busy) return json(409, { error: "The limit card is busy; try again" });
    return json(200, { removed });
  } catch (error) {
    const failed = error as { status?: number; message?: string };
    return json(failed.status || 400, { error: failed.message || "Bad request" });
  }
}
