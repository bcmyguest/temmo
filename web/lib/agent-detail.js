// Pure helper: the muted detail shown after an agent's address in chat.

/** The model then the place, joined by a middle dot: "composer-2.5 · cursor-teams"; "" when neither is known. */
export function agentDetail(agent) {
  return [agent?.model, agent?.where].filter(Boolean).join(" · ");
}

/** A sidebar session row's detail: its team role, harness:model, then the place: "senior · claude:opus-5-5 · openshell". */
export function sessionRowDetail(agent) {
  if (!agent) return "";
  const harness = agent.peer || String(agent.id || "").split("#")[0];
  const model = harness && agent.model ? harness + ":" + agent.model : harness || agent.model;
  return [agent.role, model, agent.where].filter(Boolean).join(" · ");
}
