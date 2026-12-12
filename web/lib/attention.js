// One attention count for every surface: open approvals and unanswered questions, with a crashed run shown as Failed instead.

/** A session that went offline with a crash reason (the runner's exit or stall), which only a restart brings back. */
export function isCrashed(agent) {
  return !agent?.online && typeof agent?.offlineReason === "string" && agent.offlineReason !== "";
}

/** Pending items still open: not expired. An item without expiresAt never expires. */
export function openItems(pending, now) {
  return (pending || []).filter(item => !(item.expiresAt && item.expiresAt < now)).length;
}

/**
 * The attention count: each open pending item (approval or question) on a placed session that did not crash counts once;
 * a session the operator is asked about with no pending item still counts once. taskQuestions are unanswered task
 * questions ({by, owner}); each counts once when its asker or its owner is a live session, as needsYou does.
 */
export function attentionCount(agents = [], now, taskQuestions = []) {
  const live = new Set(agents.filter(agent => !agent.gone && !isCrashed(agent)).map(agent => agent.id));
  const sessions = agents.reduce((total, agent) => {
    if (!live.has(agent.id)) return total;
    return total + (openItems(agent.pending, now) || (agent.waiting === true ? 1 : 0));
  }, 0);
  return sessions + taskQuestions.filter(question => live.has(question.by) || live.has(question.owner)).length;
}
