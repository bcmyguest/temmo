import { Fragment, useEffect, useId, useState } from "react";
import { Check } from "lucide-react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { OPENSHELL_INSTALL, OPENSHELL_MISSING, OPENSHELL_NEEDS } from "../../lib/openshell-install";
import { ask, SettingSwitch, useSetting } from "./setting-switch";

type Settings = { hostStarts: boolean };
type Fix = { lead: string; command: string };

const URL = "/api/host-starts";
// Fired on window once the setting is stored elsewhere, so an open Settings page reads it again.
const CHANGED = "temmo:host-starts";
const RISK = "The agent can then read and change anything your account can.";

/** The remembered choice to start without a sandbox when none is usable, in Settings (GET and PUT /api/host-starts). */
export function HostStartsSetting({ className }: { className?: string }) {
  const { settings, error, busy, load, save } = useSetting<Settings>(URL);
  useEffect(() => {
    const changed = () => void load();
    window.addEventListener(CHANGED, changed);
    return () => window.removeEventListener(CHANGED, changed);
  }, [load]);
  return <SettingSwitch title="Run without a sandbox" className={className} checked={settings?.hostStarts ?? false} disabled={!settings || busy} busy={busy} error={error} onChange={hostStarts => void save({ hostStarts })} folded="When this applies"
    about="When no sandbox is available, sessions start on this machine without asking. Agents started by other agents, and builders, still need the sandbox.">
    <p>{RISK}</p>
  </SettingSwitch>;
}

function Command({ text }: { text: string }) {
  return <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-3">
    {/* A flag such as --local stays on one line; a long URL wraps. */}
    <code className="min-w-0 flex-1 py-2 font-mono text-xs">{text.split(" ").map((word, at) => <Fragment key={at}>{at > 0 && " "}<span className={word.length > 30 ? "break-all" : "whitespace-nowrap"}>{word}</span></Fragment>)}</code>
    <CopyButton text={text} className="shrink-0 pointer-coarse:[&_button]:size-11"/>
  </div>;
}

/** Shown in the composer in place of a silent host start: why there is no sandbox, and the choice to go on without one. */
export function NoSandboxNotice({ title = "No sandbox for this session", reason, fix, disabled, accept }: { title?: string; reason: string; fix?: Fix | null; disabled?: boolean; accept: () => void }) {
  const id = useId();
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    if (remember) {
      setBusy(true);
      const saved = await ask<Settings>(URL, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ hostStarts: true }) });
      setBusy(false);
      if (!saved.ok) { setError("Not remembered: " + saved.error); return; }
      window.dispatchEvent(new Event(CHANGED));
    }
    accept();
  }
  return <section aria-labelledby={id} data-new-session-status="no-sandbox" className="mt-2 flex flex-col gap-2 rounded-xl border bg-card p-3 text-sm">
    <h3 id={id} className="font-medium">{title}</h3>
    {reason === OPENSHELL_MISSING && <>
      <p>Recommended: install OpenShell on the computer that runs Temmo. {OPENSHELL_NEEDS} Then run setup again to finish.</p>
      <Command text={OPENSHELL_INSTALL}/>
    </>}
    <p role="status" className="text-muted-foreground">{reason[0]?.toUpperCase() + reason.slice(1)}. {fix ? fix.lead + ":" : `You can still run it without one. ${RISK}`}</p>
    {fix && <Command text={fix.command}/>}
    {fix && <p className="text-muted-foreground">You can still run it without one. {RISK}</p>}
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={disabled || busy} onClick={() => void run()}>Run on this machine, no sandbox</Button>
      <Checkbox checked={remember} onCheckedChange={next => setRemember(next === true)} disabled={disabled || busy}
        className="group inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9">
        <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center rounded-[3px] border border-muted-foreground group-data-[checked]:border-selected group-data-[checked]:bg-selected">
          <CheckboxIndicator className="text-selected-foreground"><Check className="size-3" strokeWidth={3}/></CheckboxIndicator>
        </span>
        Remember on this machine
      </Checkbox>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}
