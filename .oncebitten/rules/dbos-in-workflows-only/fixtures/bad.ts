import { DBOS } from "@dbos-inc/dbos-sdk";

/** Waits for a call node's child pattern run and returns its outcome. */
export async function childOutcome(runId: string) {
  const handle = DBOS.retrieveWorkflow<{ status: string }>(runId);
  return (await handle.getResult()).status;
}
