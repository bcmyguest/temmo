/**
 * Whether a permission request may be allowed from its notification alone (docs/phone-ui.md). The card's summary shows
 * one line of one field, so only the machine that holds the full input can say that nothing is hidden.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- hook input is harness JSON read field by field
type Json = any;

/** The longest command a notification shows whole. */
export const GLANCE_MAX = 200;
const SHELL = /^(bash|shell)$/i;
// Fields beside the command that change nothing about what runs; any other field sends the operator to the thread.
const QUIET_FIELDS = new Set(["command", "description", "timeout"]);
// Line breaks, control characters and invisible or direction-changing marks: the shown text is not what runs.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
// Commands that delete, publish, escalate, reach another machine or run text the line does not show.
const RISKY = [
  /(^|[\s;&|(/'"])(sudo|doas|su|eval|exec|source|dd|shred|truncate|mkfs\S*|fdisk|chown|chmod|kill|pkill|killall|shutdown|reboot|systemctl|service|crontab|passwd|tee|ln|cp|npx|bunx|uvx|pipx|make|just|ssh|scp|rsync|nc|curl|wget|xargs|terraform|kubectl|helm|aws|gcloud|az)(\s|$)/i,
  /(^|[\s;&|(/'"])(\.|rm|rmdir|unlink|mv)\s/i,
  /\bgit\b.*\s(push|reset|clean|rebase|checkout|restore|branch|tag|filter-branch|filter-repo|stash|config|merge|update-ref)\b/i,
  /\b(gh|glab)\b/i,
  /\b(npm|pnpm|yarn|cargo|gem|twine|uv|docker|podman)\b.*\s(publish|upload|push|unpublish|deprecate|login|prune|rm|rmi|kill)\b/i,
  /\b(drop|truncate|delete|alter|update|insert)\s+(table|database|schema|from|into|\w+\s+set)\b/i,
  /\bfind\b.*\s-(delete|exec|execdir|ok)\b/i,
  /\|\s*(\S*\/)?(sh|bash|zsh|dash|fish|python\d?|node|perl|ruby|php)\b/i,
  /\b(sh|bash|zsh|dash|fish|python\d?|node|perl|ruby|php|deno|bun)\s+(-\w*[cepr]\w*|--eval|--print)\b/i,
  /\$|`|<\(|>/,
  /\.(ssh|env|aws|gnupg|netrc|pem)\b|credential|secret|token|passw/i,
  /\bsed\b.*\s(-\w*i|--in-place)/i,
  /\b(deploy|release|publish|destroy|install|uninstall|migrate|dlx)\b/i,
  /(--force|--no-verify|--hard|--dangerously\S*|--yolo)\b/i,
];

// Joining the error stream or dropping output writes no file.
const HARMLESS_REDIRECT = /\d?>&\d|[\d&]?>\s*\/dev\/null(?=\s|$)/g;

// Codex reports a call as its login shell running the line; the line is what the rules read.
const SHELL_WRAPPER = /^(\S*\/)?(ba|z)?sh -l?c (?=['"])/;

/** Whether a command does something the operator should read in the thread first. */
export function riskyCommand(command: string): boolean {
  const read = command.replace(SHELL_WRAPPER, "").replace(HARMLESS_REDIRECT, " ");
  return RISKY.some(pattern => pattern.test(read));
}

/** Whether a notification shows all of this shell call and nothing in it reads as risky. */
export function glanceable(tool: unknown, input: Json): boolean {
  if (typeof tool !== "string" || !SHELL.test(tool) || !input || typeof input !== "object") return false;
  const { command } = input;
  if (typeof command !== "string" || !command.trim() || command.length > GLANCE_MAX || HIDDEN.test(command)) return false;
  return Object.keys(input).every(key => QUIET_FIELDS.has(key)) && !riskyCommand(command);
}
