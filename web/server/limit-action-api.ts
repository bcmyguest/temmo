// GET/PUT /api/limit-action: what a usage limit does when it hits (lib/concurrency.ts limitAction), the Settings page's choice.
import { limitAction, writeLimitAction } from "../../lib/concurrency.ts";
import { assertSameOrigin } from "./ui.ts";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The setting endpoint: PUT is same-origin only; GET answers {limitAction}, PUT {limitAction} stores it and answers with the backup path. */
export async function limitActionApi(request: Request, env: NodeJS.ProcessEnv = process.env): Promise<Response> {
  try {
    if (request.method === "GET") return json(200, { limitAction: limitAction(env) });
    if (request.method !== "PUT") return json(405, { error: "GET or PUT" });
    assertSameOrigin(request, env.TEMMO_UI_ORIGIN || "");
    const { limitAction: value } = await request.json().catch(() => ({})) as { limitAction?: unknown };
    const written = writeLimitAction(value, env);
    return json(200, { limitAction: value, backup: written.backup });
  } catch (error) {
    const failed = error as { status?: number; message?: string };
    return json(failed.status || 400, { error: failed.message || "Bad request" });
  }
}
