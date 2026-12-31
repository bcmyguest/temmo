/** What a thread is for, in one line (docs/threads.md "Purpose"): stated by its start, else read from its first prompt. */

export const TEXT_MAX = 200;
export const PURPOSE_HINT = "What this work is for, in a few plain words, e.g. \"Check the login fix\". It names the agent's thread.";
// A host start hands its purpose to the hook, which records it with the session.
export const PURPOSE_ENV = "TEMMO_PURPOSE";
const LINE_MAX = 60;
// Who the agent is, not what it does: "You are the independent reviewer of PR 12." or "Act as a tester."
const PREAMBLE = /^(?:you(?:'re|’re| are| will be| act as)|act as|your role is|as (?:an?|the) (?:independent|senior|expert))\b/i;
// Markdown marks in front of a line's words: headings, quotes and bullets.
const MARKS = /^(?:#{1,6}\s+|>\s*|[-*+]\s+)+/;
// A label with nothing after it, a rule, a code fence, a tag, or a line temmo wrote.
const EMPTY = /^(?:[\w /&-]{1,40}:|[-=*_`~]{3,}.*|\[temmo\].*|<\/?[\w-]+>.*)$/;
// A heading that names a section of the prompt, not the work.
const SECTION = /^(?:task|goals?|context|background|role|overview|summary|instructions?|objective|purpose|brief|request)$/i;
// A factory prompt starts "Task <task id>", the id being the first word after it.
const TASK = /^Task (\S+)/;
// Labels whose text is the work itself.
const LABEL = /^(?:task|goal|objective|purpose|title|request)\s*:\s*/i;

export const clean = (value: unknown, max = TEXT_MAX) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

/** Text without its first sentence; "" when it holds one sentence. */
const afterSentence = (text: string): string => /^.*?[.!?:](?:\s+|$)(.*)$/.exec(text)?.[1].trim() ?? "";

/** A prompt's first line that says what to do, clipped to 60: never a role preamble, a bare label or temmo's own note. */
export function promptPurpose(prompt: unknown): string {
  for (const raw of String(prompt ?? "").split(/\r?\n/)) {
    let line = raw.replace(/\s+/g, " ").trim().replace(MARKS, "").replace(/\*\*/g, "");
    while (PREAMBLE.test(line)) line = afterSentence(line);
    if (line && !EMPTY.test(line) && !SECTION.test(line)) return clean(line.replace(LABEL, ""), LINE_MAX);
  }
  return "";
}

/** The purpose a caller stated, as one line; "" when it gave none. A long one is cut, never refused. */
export const statedPurpose = (value: unknown): string => (typeof value === "string" ? clean(value.replace(/\s+/g, " ")) : "");

type NamedTask = { id?: string; title?: string };

/** A "Task <id>…" line as that task's own title when the list holds the id, else the text as it is: the one rule for a task thread's name. */
export function taskThreadTitle(title: string | undefined, tasks: NamedTask[] = []): string | undefined {
  const id = TASK.exec(title || "")?.[1]?.replace(/[….:]+$/, "");
  const task = id && tasks.find((item) => item.id === id);
  return task && task.title?.trim() ? task.title.trim() : title;
}

/** What a start is for: the purpose it stated, else its task's title, else its prompt's first meaningful line. */
export function startPurpose({ purpose, taskId, prompt }: { purpose?: unknown; taskId?: unknown; prompt?: unknown }, tasks: NamedTask[] = []): string {
  const task = typeof taskId === "string" && taskId ? tasks.find((item) => item.id === taskId) : undefined;
  return statedPurpose(purpose) || statedPurpose(task?.title) || statedPurpose(taskThreadTitle(promptPurpose(prompt), tasks));
}
