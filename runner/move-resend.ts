// Moving a thread while its turn runs: the cut turn's operator message is resent to the heir, once, so the work picks up.
// The note goes before the operator text; attachments ride along in the text and messageIds.
export const MOVE_RESEND_NOTE = "The previous agent was stopped while working on this message. Check what is already done, then finish it.";

// oxlint-disable-next-line typescript/no-explicit-any -- session runtimes are JSON
type Json = any;

// The cut turn's held inputs, narrowed to what the operator typed: peer, schedule, system-started turns and commands never resend.
// A text that already carries the note (this thread moved before) keeps its operator text: strip the note, then prepend
// it again, so the resend is a fixed point and an operator who typed the note verbatim loses nothing.
export function cutResend(s: Json) {
  const held = Array.isArray(s.record?.heldTurn) ? s.record.heldTurn : [];
  const mine = held.filter((i: Json) => i && i.operator === true && !i.system && !i.command);
  if (!mine.length) return null;
  const note = `${MOVE_RESEND_NOTE}\n\n`;
  const texts = mine.map((i: Json) => {
    const text = String(i.text ?? "");
    return text.startsWith(note) ? text.slice(note.length) : text;
  });
  const messageIds = [...new Set(mine.flatMap((i: Json) => (Array.isArray(i.messageIds) ? i.messageIds : i.id ? [i.id] : [])))];
  return { text: `${note}${texts.join("\n\n")}`, messageIds, operator: true };
}
