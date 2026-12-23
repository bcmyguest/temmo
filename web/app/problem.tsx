import type { ReactNode } from "react";

/** A failure, in the console's red box; a screen reader announces it when it appears. */
export function Problem({ text, children }: { text: ReactNode; children?: ReactNode }) {
  return <div role="alert" className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
    <span className="min-w-0 flex-1 break-words">{text}</span>{children}
  </div>;
}
