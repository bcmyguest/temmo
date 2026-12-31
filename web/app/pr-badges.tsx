"use client";
// A thread's pull requests as small numbered badges.
import { GitPullRequest } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Thread } from "@/lib/thread-groups";

const PR_TONE = { merged: "text-foreground", open: "text-foreground", draft: "text-muted-foreground", closed: "text-muted-foreground line-through" } satisfies Record<string, string>;

export function PrBadges({ prs }: { prs?: Thread["prs"] }) {
  if (!prs?.length) return null;
  return <span className="flex shrink-0 items-center gap-1.5">
    {prs.map(pr => {
      const cls = cn("inline-flex items-center gap-0.5 font-mono text-xs", PR_TONE[pr.state as keyof typeof PR_TONE] || "text-muted-foreground");
      const title = "PR #" + pr.number + " · " + pr.state;
      const body = <><GitPullRequest aria-hidden className="size-3"/>{pr.number}</>;
      // A known url makes the badge a link; a PR recorded without one stays a plain badge.
      return pr.url
        ? <a key={pr.id || pr.number} href={pr.url} target="_blank" rel="noreferrer noopener" title={title} data-pr={pr.state} className={cn(cls, "hover:underline")}>{body}</a>
        : <span key={pr.id || pr.number} title={title} data-pr={pr.state} className={cls}>{body}</span>;
    })}
  </span>;
}
