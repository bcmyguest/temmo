// Send now for a message the runner already delivered under dedupe ntfy:<id>:<label>.
type SendAnswer = { status?: string; steerable?: boolean; detail?: string };
type Held = { status?: string; harness?: string };
type SendNowRunner = {
  get(target: string): Held | null | undefined;
  harnesses(): Promise<Array<{ harness: string; capabilities?: { steer?: boolean } }>> | Array<{ harness: string; capabilities?: { steer?: boolean } }>;
  send(target: string, msg: { text: unknown; steer: boolean | "interrupt"; messageIds?: string[]; dedupe?: string; operator?: boolean }): Promise<SendAnswer>;
  interrupt(target: string): Promise<{ status?: string }>;
};

export async function sendQueuedNow(runner: SendNowRunner, target: string, input: { text?: unknown; id?: unknown } = {}) {
  const id = typeof input.id === "string" ? input.id : "";
  const label = target.split("#")[1] || "";
  const extra = id ? { messageIds: [id], dedupe: `ntfy:${id}:${label}` } : {};
  const view = runner.get(target);
  const listed = await runner.harnesses();
  const rows = Array.isArray(listed) ? listed : [];
  const canSteer = rows.find((h) => h.harness === view?.harness)?.capabilities?.steer === true;
  let result = await runner.send(target, { text: input.text, steer: true, operator: true, ...extra });
  if (result?.status === "queued" && result.steerable === false && view?.status === "running") {
    result = await runner.send(target, { text: input.text, steer: "interrupt", operator: true, ...extra });
  }
  // A harness that cannot steer queued the first copy. The repeat is a duplicate, and the turn still has to be cut.
  if (result?.status === "duplicate" && !canSteer && runner.get(target)?.status === "running") {
    await runner.interrupt(target);
    return { status: "interrupted", detail: "the running turn was cut; this message starts the next one" };
  }
  if (result?.status === "duplicate" && canSteer) return { status: "steered" };
  return result;
}
