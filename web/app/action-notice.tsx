// What came of the operator's actions: a grey line for the last success, a red box for every failure.
// A failure stays until it is dismissed, retried, or replaced by a newer try of the same action.
import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { failureKey, turnFailure, type Failure, type Read } from "@/lib/action-result";
import { cn } from "@/lib/utils";
import { short } from "./chat-shared";
import { Problem } from "./problem";

const DONE_MS = 6_000;
export const SAVING = "Saving…";

export type Attempt = { path: string; payload: Record<string, unknown>; fallback: string; image?: File; kind?: string; turnEndAt?: number };
type Failed = Failure & { id: number; key: string; at: string; attempt: Attempt };

export function useActionNotices() {
  const [notice, setNotice] = useState("");
  const [quiet, setQuiet] = useState(false);
  const [failed, setFailed] = useState<Failed[]>([]);
  const count = useRef(0);
  useEffect(() => {
    // A change still on its way keeps its line until it is answered.
    if (!notice || notice === SAVING) return;
    const timer = setTimeout(() => setNotice(""), DONE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  /** Records how an attempt ended; `at` is the stream it started from, `shown` whether its success still belongs on screen. */
  const settle = useCallback((attempt: Attempt, read: Read, at: string, shown: boolean) => {
    const key = failureKey(attempt.kind || attempt.path, attempt.payload);
    const id = ++count.current;
    setFailed(list => [...list.filter(item => item.key !== key), ...(read.ok ? [] : [{ ...read, id, key, at, attempt }])]);
    if (!shown) return setNotice(current => current === SAVING ? "" : current);
    setQuiet(false);
    setNotice(read.ok ? read.text : "");
  }, []);
  /** Says a line its card already shows, for a screen reader only. */
  const hear = useCallback((text: string) => { setQuiet(true); setNotice(text); }, []);
  const dismiss = useCallback((id: number) => setFailed(list => list.filter(item => item.id !== id)), []);
  return { notice, quiet, setNotice, failed, settle, hear, dismiss };
}

/** The failures to show now; one whose turn has ended leaves for good, so it cannot come back on another screen. */
export function useOpenFailures(failed: Failed[], agents: { id: string; turnEndAt?: number }[], dismiss: (id: number) => void) {
  useEffect(() => { for (const item of failed) if (!turnFailure(item, agents)) dismiss(item.id); }, [failed, agents, dismiss]);
  return failed.flatMap(item => turnFailure(item, agents) ?? []);
}

/** Where a failed action was aimed, for a failure read from another screen. */
function placeOf({ payload }: Attempt) {
  const target = typeof payload.target === "string" && payload.target !== "all" ? short(payload.target) : "";
  return [payload.project, target].filter(Boolean).join(" · ");
}

export function ActionNotice({ notice, quiet, failed, at, disabled, retry, dismiss, className }: { notice: string; quiet?: boolean; failed: Failed[]; at: string; disabled: boolean;
  retry: (attempt: Attempt) => void; dismiss: (id: number) => void; className?: string }) {
  const line = useRef<HTMLDivElement>(null);
  // The pressed button leaves with its box, so focus waits on the line that says what came next.
  const leave = (then: () => void) => { line.current?.focus(); then(); };
  return <div className={cn("mx-auto w-full max-w-3xl shrink-0 px-3", className)}>
    {failed.length > 0 && <div className="flex max-h-[40dvh] flex-col gap-2 overflow-y-auto overscroll-contain py-2">
      {failed.map(item => <div key={item.id} data-action-failure>
        <Problem text={<span className="flex flex-col items-start gap-2 md:flex-row md:items-center">
          <span className="min-w-0 max-w-full flex-1">
            <span className="block font-medium">{item.what}{item.at !== at && placeOf(item.attempt) && <span className="font-normal text-muted-foreground"> in {placeOf(item.attempt)}</span>}</span>
            <span className="block">{item.why}</span>
            <span className="block text-muted-foreground">{item.next}</span>
          </span>
          {item.retry && <Button type="button" size="sm" variant="outline" className="max-md:min-h-11" aria-label={"Retry: " + item.what} disabled={disabled}
            onClick={() => leave(() => retry(item.attempt))}><RotateCw aria-hidden/>Retry</Button>}
        </span>}>
          <Button type="button" size="icon" variant="ghost" className="self-start max-md:size-11" aria-label={"Dismiss: " + item.what} onClick={() => leave(() => dismiss(item.id))}><X aria-hidden/></Button>
        </Problem>
      </div>)}
    </div>}
    <div ref={line} role="status" tabIndex={-1} className={cn("px-1 text-center text-xs text-muted-foreground outline-none", notice === SAVING && "py-2 text-sm text-foreground", quiet && "sr-only")}>{notice}</div>
  </div>;
}
