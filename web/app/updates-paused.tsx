import { CopyButton } from "@/components/ui/copy-button";
import { cn } from "@/lib/utils";
import type { DeployHold } from "@/lib/deploy-hold";

const RETURN = "temmo deploy --main";

/** Every screen shows this while auto deploy holds because another tree is live. No signed action returns to main, so it gives the command. */
export function UpdatesPaused({ hold }: { hold?: DeployHold }) {
  if (!hold) return null;
  return <section aria-label="Updates paused" className="flex shrink-0 items-center gap-2 border-b border-amber-500 bg-amber-500/15 px-3 py-1.5 text-sm">
    <div className="min-w-0 flex-1">
      <p role="status" className="break-words">
        <strong className="font-semibold">Updates paused{hold.behind === undefined ? "" : `, ${hold.behind} behind`}</strong>
        {" · "}merged changes are not live.
      </p>
      <p className="line-clamp-2 break-words">Running {hold.subject && <>“{hold.subject}” </>}<span className={cn("break-all", hold.subject && "text-muted-foreground")}>{hold.place}</span></p>
      <p>To return, run <code className="font-mono">{RETURN}</code></p>
    </div>
    <CopyButton text={RETURN} className="pointer-coarse:[&_button]:size-11"/>
  </section>;
}
