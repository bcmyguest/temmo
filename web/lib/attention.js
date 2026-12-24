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

// Approval cards the host answers itself or delivers to the project channel, so the answer counts without the asking process.
const OUTLIVES_SESSION = new Set(["ask_question", "usage_limit", "sandbox_change"]);

/** True when an answer still does something after the asking session crashed or lost its worktree. A tool permission does not. */
function outlivesSession(item) {
  return item.kind === "Question" || OUTLIVES_SESSION.has(item.approval?.tool);
}

/**
 * Everything that waits on the operator, for the snapshot's lists and for attentionCount. A session's pending items
 * (approvals and questions) wait; after a crash, or once its worktree is gone, only those that outlive it do. A live session
 * the operator is asked about with no pending item is a RunRequest, answered in its chat; one whose agent has no login is a Login. taskQuestions are unanswered task
 * questions: the answer goes to the task store, so each waits whatever became of its asker. others wait whoever sent them:
 * builds to review, suspended runs and prompts from sessions the registry no longer lists.
 */
export function waitingItems(agents = [], now, taskQuestions = [], others = []) {
  return [
    ...agents.flatMap(agent => {
      const open = openItems(agent.pending, now);
      if (agent.gone || isCrashed(agent)) return open.filter(outlivesSession);
      return [
        ...(open.length || agent.waiting !== true ? open : [{ kind: "RunRequest", from: agent.id }]),
        ...(agent.login ? [{ kind: "Login", from: agent.id, login: agent.login }] : []),
      ];
    }),
    ...taskQuestions,
    ...openItems(others, now),
  ];
}

/** The attention count: how many items waitingItems lists. */
export function attentionCount(agents, now, taskQuestions, others) {
  return waitingItems(agents, now, taskQuestions, others).length;
}

/** The items none of these sessions sent or owns: what a list of sessions leaves out of its Waiting on you count. */
export function waitingElsewhere(items = [], sessions = []) {
  const shown = new Set(sessions);
  return items.filter(item => !shown.has(item.from) && !shown.has(item.owner)).length;
}

/** The link under such a list to the items it leaves out. */
export function elsewhereLabel(count, shown) {
  return count + (shown ? " more" : "") + " in Decisions";
}
