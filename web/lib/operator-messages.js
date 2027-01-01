// Operator chat messages for terminal prompts and for answers to agent questions.
import { withoutAgentNotes } from "../../lib/machine-prompt.ts";

// A typed prompt within this many seconds of an operator message with the same text is that message echoed back.
export const ECHO_WINDOW_S = 300;

const peerOf = address => String(address || "").split("#")[0];

// A sent message reaches the prompt's session: addressed to it, its peer, or all.
const reaches = (message, agent) => !message.to || message.to === agent || message.to === peerOf(agent) || message.to === "all";

/**
 * Prompts as chat messages, with operator echoes and temmo's notes to the agent removed.
 * @param {(agent: string) => boolean} [owned] the runner gave this agent its prompts: nobody typed them in a terminal, and the agent has them
 */
export function terminalMessages(prompts, sent, owned = _agent => false) {
  const operator = sent.filter(message => message.from === "operator");
  return prompts
    .map(item => ({ ...item, input: withoutAgentNotes(item.input) }))
    .filter(item => item.system || !operator.some(message => message.body.trim() === item.input.trim() && reaches(message, item.agent) && Math.abs(message.time - item.time) <= ECHO_WINDOW_S))
    .map(item => {
      const sender = item.system ? "system" : "operator";
      return { id: item.id, time: item.time, kind: "Message", sender, from: sender, to: item.agent, body: item.input, ...(item.system ? { system: true } : owned(item.agent) ? { receipt: "read" } : { terminal: true }) };
    });
}

/** The text of an operator answer: the chosen labels, the decision, or the typed reply when no decision applies. */
export function answerText(decision, typed) {
  if (!decision) return typed;
  if (decision.answers) return Object.values(decision.answers).join(", ");
  return decision.behavior;
}

/** An operator answer as a chat message to the asking session, linked to its question by replyTo. */
export function answerMessage({ id, time, asker, question, body, by }) {
  return { id, time, kind: "Message", sender: "operator", from: "operator", to: asker, body, replyTo: question, ...(by ? { by } : {}) };
}
