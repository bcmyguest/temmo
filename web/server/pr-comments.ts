// The PR tab's review comments: reads them when asked, never on a timer, and records which ones the operator sent.
import fs from "node:fs";
import path from "node:path";
import { MAX_BODY_CHARS } from "../../lib/config.ts";
import { landRun, type LandRun } from "../../lib/land.ts";
import { COMMENT_TIMEOUT_MS, commentsMessage, readPrComments, type ReviewComment } from "../../lib/pr-comments.ts";
import { readJson, updateJson } from "../../lib/store.ts";

export const SENT_FILE = "pr-comments-sent.json";
const PICK_LIMIT = 100;

type Sent = Record<string, { version: string; at: number; to: string }>;
export type Where = { file: string; cwd: string; env: NodeJS.ProcessEnv };
export type Pick = { id: string; version: string };
/** A comment as the browser lists it. sentAt is set while the text sent is the text shown; edited means an older text was sent. */
export type ListedComment = ReviewComment & { sentAt?: number; sentTo?: string; edited?: boolean };
/** One open PR of the thread; error says why its comments could not be read. */
export type ListedPr = { number: number; state?: string; partial?: boolean; comments: ListedComment[]; error?: string };

const boundedRun: LandRun = (file, argv, options) => landRun(file, argv, options, COMMENT_TIMEOUT_MS);

export const isPicks = (value: unknown): value is Pick[] => Array.isArray(value) && value.length > 0 && value.length <= PICK_LIMIT
  && value.every(item => typeof item?.id === "string" && typeof item?.version === "string");

/** One project's review comments. sentPath is the record of what was sent, which outlives a reload and a restart. */
export function prComments(sentPath: string, { run = boundedRun, now = Date.now }: { run?: LandRun; now?: () => number } = {}) {
  const read = (where: Where, number: number) => readPrComments({ run, ...where, number });
  return {
    /** Each PR's unresolved comments; one PR that cannot be read does not hide the others. */
    async list(where: Where, numbers: number[]): Promise<ListedPr[]> {
      const sent = readJson<Sent>(sentPath) ?? {};
      return Promise.all(numbers.map(async number => {
        try {
          const found = await read(where, number);
          return { number, ...found, comments: found.comments.map((comment): ListedComment => {
            const last = sent[comment.id];
            if (!last) return comment;
            return last.version === comment.version ? { ...comment, sentAt: last.at, sentTo: last.to } : { ...comment, edited: true };
          }) };
        } catch (error) { return { number, comments: [], error: (error as Error).message }; }
      }));
    },
    /** The message for the picked comments, read again now; "changed" when one no longer reads as the operator saw it. */
    async compose(where: Where, number: number, picks: Pick[], note: string): Promise<{ text: string } | { changed: true } | { over: number }> {
      const { comments } = await read(where, number);
      const wanted = new Map(picks.map(pick => [pick.id, pick.version]));
      const picked = comments.filter(comment => wanted.get(comment.id) === comment.version);
      if (picked.length !== wanted.size) return { changed: true };
      const text = commentsMessage(number, picked, note);
      return text.length > MAX_BODY_CHARS ? { over: text.length - MAX_BODY_CHARS } : { text };
    },
    mark(picks: Pick[], to: string): void {
      fs.mkdirSync(path.dirname(sentPath), { recursive: true, mode: 0o700 });
      const at = now();
      updateJson<Sent>(sentPath, current => ({ ...current, ...Object.fromEntries(picks.map(({ id, version }) => [id, { version, at, to }])) }));
    },
  };
}
