import { Fragment } from "react";
import { CopyButton } from "@/components/ui/copy-button";

/** A command to run in a terminal, with its copy button. */
export function CommandLine({ text }: { text: string }) {
  return <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-3">
    {/* A flag such as --local stays on one line; a long URL wraps. */}
    <code className="min-w-0 flex-1 py-2 font-mono text-xs">{text.split(" ").map((word, at) => <Fragment key={at}>{at > 0 && " "}<span className={word.length > 30 ? "break-all" : "whitespace-nowrap"}>{word}</span></Fragment>)}</code>
    <CopyButton text={text} className="shrink-0 pointer-coarse:[&_button]:size-11"/>
  </div>;
}
