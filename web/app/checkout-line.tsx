import { GitBranch } from "lucide-react";

type Checkout = { branch?: string; head?: string; detached?: boolean };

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
