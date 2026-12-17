import type { Workflows } from "./workflows.ts";

/** Waits for a call node's child pattern run and returns its outcome. */
export async function childOutcome(wf: Workflows, runId: string) {
  const result = await wf.result(runId) as { status: string };
  return result.status;
}
