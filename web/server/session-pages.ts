// Home and Sessions send the active cards first, then the rest, so the phone is not held on one full registry.
type Card = {
  id: string;
  parent?: string;
  online?: boolean;
  afkHold?: boolean;
  openCallAt?: number;
  lastActivityAt?: number;
  seenAt?: number;
  pending?: unknown[];
  waiting?: boolean;
  taskQuestion?: boolean;
  offlineReason?: string;
  login?: unknown;
  runningJobs?: number;
};

const PAGE_AFTER = 40;
const ACTIVE_MS = 60_000;

function active(card: Card, now: number) {
  return Boolean(card.online || card.afkHold || card.openCallAt || card.pending?.length || card.waiting || card.login || card.taskQuestion || card.offlineReason || card.runningJobs
    || (card.lastActivityAt && now - card.lastActivityAt < ACTIVE_MS));
}

/** The first session page: live, waiting, failed and just-active cards, with parents and children kept together. */
export function pageSessions(cards: Card[], now: number, page: string | undefined) {
  if (page !== "active" || cards.length <= PAGE_AFTER) return { sessions: cards, sessionsPending: false };
  const byId = new Map(cards.map(card => [card.id, card]));
  const keep = new Set<string>();
  const mark = (id: string | undefined) => {
    if (!id || keep.has(id) || !byId.has(id)) return;
    keep.add(id);
    mark(byId.get(id)?.parent);
  };
  for (const card of cards) if (active(card, now)) mark(card.id);
  // One pass misses a grandchild listed before its parent.
  for (let grew = true; grew;) {
    grew = false;
    for (const card of cards) {
      if (card.parent && keep.has(card.parent) && !keep.has(card.id)) { mark(card.id); grew = true; }
    }
  }
  let sessions = cards.filter(card => keep.has(card.id));
  if (!sessions.length) {
    sessions = [...cards].sort((a, b) => (b.lastActivityAt || b.seenAt || 0) - (a.lastActivityAt || a.seenAt || 0)).slice(0, PAGE_AFTER);
  }
  return { sessions, sessionsPending: sessions.length < cards.length };
}

/** The first frame of a long list: the same state with only its first page, so opening a view builds its state once. */
export function firstPage<T extends { sessions?: Card[] }>(state: T): T {
  if (!state.sessions) return state;
  const { sessions, sessionsPending } = pageSessions(state.sessions, Date.now(), "active");
  return sessionsPending ? { ...state, sessions, sessionsPending } : state;
}

/** Only Teams draws a run's handoff log and definition, on the plain project stream; every other view omits them. */
export function slimRuns<T extends { handoffs?: unknown; definition?: unknown }>(runs: T[]) {
  return runs.map(({ handoffs: _handoffs, definition: _definition, ...rest }) => rest);
}

/** Only Teams draws a pattern's team.dot text and handoffs; the composer's mentions keep its roles. */
export function slimPatterns<T extends { dot?: unknown; handoffs?: unknown }>(patterns: T[]) {
  return patterns.map(({ dot: _dot, handoffs: _handoffs, ...rest }) => rest);
}
