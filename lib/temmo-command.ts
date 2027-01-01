/** The `temmo` command setup puts in ~/.local/bin: a small script that runs the installed app. */
import fs from "node:fs";
import path from "node:path";
import { PACKAGE_NAME } from "./names.ts";
import { appDir } from "./npm-app.ts";

/** The form that works without an installed `temmo`; @latest keeps an older Node from getting npm's 0.0.0 placeholder. */
export const NPX = `npx ${PACKAGE_NAME}@latest`;
// Second line of the script; a file without it belongs to someone else and is left alone.
const MARK = "# temmo-managed: written by temmo setup, removed by temmo uninstall";

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
const read = (file: string): string => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };

export const commandFile = (home: string): string => path.join(home, ".local", "bin", "temmo");

/** Whether setup wrote this file. */
export const isOurCommand = (file: string): boolean => read(file).includes(`\n${MARK}\n`);

// The Node setup ran on, as the services use; the one on PATH once that is gone.
const script = (app: string) => `#!/bin/sh
${MARK}
node=${quoted(process.execPath)}
[ -x "$node" ] || node=node
exec "$node" ${quoted(path.join(app, "scripts", "temmo.mjs"))} "$@"
`;

const sameFile = (a: string, b: string): boolean => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; } };

/** The `temmo` this PATH runs, or ""; npx puts its own in node_modules/.bin, which is gone after the command. */
export function temmoOnPath(env: NodeJS.ProcessEnv): string {
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (!path.isAbsolute(dir) || dir.split(path.sep).includes("node_modules")) continue;
    const file = path.join(dir, "temmo");
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  }
  return "";
}

/** Whether this file is the one `npm install -g @temmo/cli` links. */
export function isNpmGlobal(file: string): boolean {
  try { return fs.realpathSync(file).includes(`${path.sep}node_modules${path.sep}${PACKAGE_NAME}${path.sep}`); } catch { return false; }
}

/** How this shell runs temmo: the command when PATH has one of ours, else through npx. */
export function temmoWord(env: NodeJS.ProcessEnv): string {
  const found = temmoOnPath(env);
  return found && (isOurCommand(found) || isNpmGlobal(found)) ? "temmo" : NPX;
}

/** Writes ~/.local/bin/temmo unless another `temmo` exists there or on PATH; returns the line setup prints. */
export function installCommand({ env, home }: { env: NodeJS.ProcessEnv; home: string }): string {
  const file = commandFile(home);
  const onPath = temmoOnPath(env);
  const other = [onPath, fs.lstatSync(file, { throwIfNoEntry: false }) ? file : ""].find((found) => found && !isOurCommand(found));
  if (other) return isNpmGlobal(other) ? `command: temmo, from ${other}` : `command: kept ${other}, which setup did not write; run Temmo with: ${NPX}`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, script(appDir(home)), { mode: 0o755 });
    fs.chmodSync(file, 0o755);
  } catch (error) { return `command: could not write ${file}: ${(error as Error).message}; run Temmo with: ${NPX}`; }
  return onPath && sameFile(onPath, file) ? `command: temmo, in ${file}` : `command: wrote ${file}, but ${path.dirname(file)} is not on your PATH; until it is, run: ${NPX}`;
}
