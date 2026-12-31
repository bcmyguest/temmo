import { useEffect } from "react";
import { SettingSwitch, useSetting } from "./setting-switch";

type Settings = { autoMerge: boolean; fixed: boolean };

/** Fired on window once the setting is stored, so the PR list and a second copy of the switch read it again. */
export const AUTO_MERGE_CHANGED = "temmo:auto-merge";

/** The auto-merge switch, on the pull requests page and in Settings (GET and PUT /api/auto-merge). */
export function AutoMergeSetting({ className }: { className?: string }) {
  const { settings, error, busy, load, save } = useSetting<Settings>("/api/auto-merge");
  useEffect(() => {
    const changed = () => void load();
    window.addEventListener(AUTO_MERGE_CHANGED, changed);
    return () => window.removeEventListener(AUTO_MERGE_CHANGED, changed);
  }, [load]);
  const change = async (autoMerge: boolean) => {
    if (await save({ autoMerge })) window.dispatchEvent(new Event(AUTO_MERGE_CHANGED));
  };
  return <SettingSwitch title="Auto-merge" className={className} folded="What auto-merge does" checked={settings?.autoMerge ?? false} disabled={!settings || settings.fixed || busy} busy={busy} error={error} onChange={on => void change(on)}
    about="Lets Approve and land hand a PR to GitHub to merge. The PR must be approved, reviewed as low or medium risk, and green. While on, it replaces Merge now. PRs that agents merge, and auto-deploy, are separate.">
    {settings?.fixed && <p>TEMMO_FORGE_AUTO_MERGE sets this on the server, so the switch cannot change it.</p>}
  </SettingSwitch>;
}
