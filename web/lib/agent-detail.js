// Pure helper: the muted detail shown after an agent's address in chat.

/** A session row's muted line: its team role, then harness:model (the harness alone without a model), joined by a middle dot. */
export function sessionDetail(agent) {
  const harness = agent?.harness || agent?.peer || String(agent?.id || "").split("#")[0];
  const model = agent?.model && harness ? `${harness}:${agent.model}` : harness;
  return [agent?.role, model].filter(Boolean).join(" · ");
}

/** The model then the place, joined by a middle dot: "composer-2.5 · cursor-teams"; "" when neither is known. */
export function agentDetail(agent) {
  return [agent?.model, agent?.where].filter(Boolean).join(" · ");
}
