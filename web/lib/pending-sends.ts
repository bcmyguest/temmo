// Operator messages shown in the chat from the tap on Send until the server's own copy arrives.

export interface ChatItem { id: string; body?: string; from?: string; sender?: string }
export interface PendingSend extends ChatItem {
  time: number; kind: "Message"; from: string; sender: string; to: string; body: string; receipt: "sending";
  quote?: { id: string; sender: string; body: string };
  /** The view the message was sent from. */
  view: string;
  /** Operator messages with this text that were already in the chat, so an old one never stands for this send. */
  known: string[];
}

const same = (item: ChatItem, body: string, operator: string) =>
  (item.from || item.sender) === operator && String(item.body || "").trim() === body.trim();

/** A message to show at once, given the chat it is sent into. */
export function pendingSend(messages: ChatItem[], { id, view, operator, to, body, time, quote }: { id: string; view: string; operator: string; to: string; body: string; time: number; quote?: { id: string; sender: string; body: string } | null }): PendingSend {
  return { id, view, time, to, body, kind: "Message", from: operator, sender: operator, receipt: "sending",
    ...(quote ? { quote: { id: quote.id, sender: quote.sender, body: quote.body } } : {}),
    known: messages.filter(item => same(item, body, operator)).map(item => item.id) };
}

/** The view's pending messages the server has not returned yet; each returned copy stands for one of them. */
export function unconfirmed(pending: PendingSend[], messages: ChatItem[], view: string): PendingSend[] {
  const used = new Set<string>();
  return pending.filter(item => item.view === view).filter(item => {
    const copy = messages.find(message => !used.has(message.id) && !item.known.includes(message.id) && same(message, item.body, item.from));
    if (copy) used.add(copy.id);
    return !copy;
  });
}
