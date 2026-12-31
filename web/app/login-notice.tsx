import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { CopyButton } from "@/components/ui/copy-button";
import { ask } from "./setting-switch";

export type Login = { name: string; command?: string };

/** An agent without a login: the command that fixes it, and what to do next. */
export function LoginNotice({ login, next, children }: { login: Login; next: string; children?: ReactNode }) {
  const id = useId();
  const { name, command } = login;
  return <section aria-labelledby={id} data-login-notice className="mx-auto mt-2 flex w-full max-w-3xl flex-col gap-2 rounded-xl border bg-card p-3 text-sm">
    <h3 id={id} role="status" className="text-base font-semibold">{name} is not logged in</h3>
    <p className="text-muted-foreground">{command ? "Run this in a terminal on the computer that runs Temmo" : `Log in with ${name}'s own CLI on the computer that runs Temmo`}, {next}</p>
    {command && <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-3">
      <code className="min-w-0 flex-1 py-2 font-mono text-xs">{command.split(" ").map((word, at) => <Fragment key={at}>{at > 0 && " "}<span className="whitespace-nowrap">{word}</span></Fragment>)}</code>
      <CopyButton text={command} className="shrink-0 pointer-coarse:[&_button]:size-11"/>
    </div>}
    {command?.includes("<provider>") && <p className="text-muted-foreground">Put the name of your model provider in place of &lt;provider&gt;.</p>}
    {children && <div>{children}</div>}
  </section>;
}

/** The chosen agent's missing login, asked for on each choice, on the window's return and when `again` changes; null while unknown. */
export function useMissingLogin(project: string, harness: string, model: string, again: unknown): Login | null {
  const [found, setFound] = useState<{ key: string; login: Login | null }>({ key: "", login: null });
  const key = [project, harness, model].join(" ");
  useEffect(() => {
    if (!harness) return;
    let live = true;
    const check = () => void ask<{ login: Login | null }>("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, harness, ...(model ? { model } : {}) }) })
      .then(answer => { if (live) setFound({ key, login: answer.ok ? answer.body.login : null }); });
    check();
    window.addEventListener("focus", check);
    return () => { live = false; window.removeEventListener("focus", check); };
  }, [key, again]);
  return found.key === key ? found.login : null;
}
