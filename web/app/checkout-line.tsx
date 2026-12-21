import { GitBranch } from "lucide-react";
import { formatTokens } from "@/lib/context-view";
import { Counts } from "./tool-diff";

type Checkout = { branch?: string; head?: string; detached?: boolean };
type Work = {
  files?: number;
  insertions?: number;
  deletions?: number;
  base?: string;
  turns?: number;
  lastTurnTokens?: number;
};

/** The branch and short head sha a session's checkout is on, so two agents in one project read apart at a glance. */
export function CheckoutLine({ checkout }: { checkout?: Checkout }) {
  if (!checkout?.head && !checkout?.branch) return null;
  const branch = checkout.branch || (checkout.detached ? "detached HEAD" : "");
  const head = (checkout.head || "").slice(0, 7);
  return <span data-checkout title={[branch && "Branch " + branch, checkout.head && "head " + checkout.head].filter(Boolean).join(", ")}
    className="flex w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
    <GitBranch aria-hidden className="size-3 shrink-0"/>
    {branch && <span className="min-w-0 truncate font-mono">{branch}</span>}
    {head && <span className="shrink-0 font-mono">{head}</span>}
  </span>;
}

/** Files changed, turn count, and last-turn tokens. A missing field stays off the card. */
export function WorkLine({ work }: { work?: Work }) {
  if (!work) return null;
  const hasFiles = Number.isSafeInteger(work.files) && typeof work.base === "string";
  const hasTurns = Number.isSafeInteger(work.turns) && (work.turns as number) > 0;
  const hasTokens = Number.isSafeInteger(work.lastTurnTokens);
  if (!hasFiles && !hasTurns && !hasTokens) return null;
  const showLines = hasFiles && Number.isSafeInteger(work.insertions) && Number.isSafeInteger(work.deletions)
    && ((work.insertions as number) > 0 || (work.deletions as number) > 0);
  return <span data-work className="flex w-full min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
    {hasFiles && <span title={"Against " + work.base}>
      {work.files} file{work.files === 1 ? "" : "s"}
      {showLines && <> · <Counts added={work.insertions ?? 0} removed={work.deletions ?? 0} className="inline"/></>}
    </span>}
    {hasFiles && (hasTurns || hasTokens) && <span aria-hidden>·</span>}
    {hasTurns && <span>{work.turns} turn{(work.turns as number) === 1 ? "" : "s"}</span>}
    {hasTurns && hasTokens && <span aria-hidden>·</span>}
    {hasTokens && <span title="Tokens in the last turn">{formatTokens(work.lastTurnTokens ?? 0)} last turn</span>}
  </span>;
}
