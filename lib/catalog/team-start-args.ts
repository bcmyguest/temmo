/** The words of `temmo team start`: its flags may sit anywhere after the subcommand. */
export type TeamStartArgs = { name: string; member: string; task: string; permission?: string; purpose?: string };

export const TEAM_START_USAGE = "usage: team start <name> <member> [--permission <mode>] [--purpose \"<what for>\"] \"<task>\"";
const FLAGS = ["--permission", "--purpose"];

/** The parsed words, or null when a flag has no value or the name or member is missing. */
export function teamStartArgs(words: string[]): TeamStartArgs | null {
  const rest = [...words];
  const values: Record<string, string> = {};
  for (const flag of FLAGS) {
    const at = rest.indexOf(flag);
    if (at < 0) continue;
    const [, value] = rest.splice(at, 2);
    if (value === undefined) return null;
    values[flag.slice(2)] = value;
  }
  const [name, member, ...task] = rest;
  return name && member ? { name, member, task: task.join(" "), ...values } : null;
}
