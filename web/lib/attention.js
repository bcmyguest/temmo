// One list of what waits on the operator, and its length as the one count: open approvals, unanswered questions and builds to review.
// A crashed run shows as Failed instead.

/** A session that went offline with a crash reason (the runner's exit or stall), which only a restart brings back. */
export function isCrashed(agent) {
  return !agent?.online && typeof agent?.offlineReason === "string" && agent.offlineReason !== "";
}

/** The items still open: not expired. An item without expiresAt never expires. */
export function openItems(items, now) {
  return (items || []).filter(item => !(item.expiresAt && item.expiresAt < now));
}

/**
 * Everything that waits on the operator, for the snapshot's lists and for attentionCount. A session's pending items
 * (approvals and questions) wait unless it crashed or its worktree is gone; one the operator is asked about with no
 * pending item is a RunRequest, answered in its chat. taskQuestions are unanswered task questions ({by, owner}); each
 * waits unless its asker crashed or is gone and no live session owns the task. others wait whoever sent them: builds to
 * review, suspended runs and prompts from sessions the registry no longer lists.
 */
export function waitingItems(agents = [], now, taskQuestions = [], others = []) {
  const lost = new Set(agents.filter(agent => agent.gone || isCrashed(agent)).map(agent => agent.id));
  const live = new Set(agents.map(agent => agent.id).filter(id => !lost.has(id)));
  return [
    ...agents.filter(agent => live.has(agent.id)).flatMap(agent => {
      const open = openItems(agent.pending, now);
      return open.length || agent.waiting !== true ? open : [{ kind: "RunRequest", from: agent.id }];
    }),
    ...taskQuestions.filter(question => !lost.has(question.by) || live.has(question.owner)),
    ...openItems(others, now),
  ];
}

/** The attention count: how many items waitingItems lists. */
export function attentionCount(agents, now, taskQuestions, others) {
  return waitingItems(agents, now, taskQuestions, others).length;
}
