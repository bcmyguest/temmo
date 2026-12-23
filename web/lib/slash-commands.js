// Slash commands the phone sends to a session, and what each harness supports. Shared by the server and the composer.
// Statuses: "supported" (verified in the harness source, binary or schema), "partial" (works for some session states only),
// "unverified" (documented, effect not checked), "unsupported" (no channel, or refused).

import { CLAUDE_CLI_MODES, CLAUDE_PERMISSION_SUMMARIES, CLAUDE_PERMISSION_VALUES, RUNNER_MODE_SUMMARIES, RUNNER_PERMISSION_MODES } from "./permission-modes.js";

export const NAME = /^[a-z][a-z0-9:_-]{0,63}$/;
// "/name word word partial": the words already typed after a command name, then the one being typed.
const TYPING_ARGS = /^\/([a-z][a-z0-9-]{0,31})\s+((?:\S+\s+)*)(\S*)$/i;
// The one mode the runner allows in OpenShell.
const OPENSHELL_MODE = "full-access";

export const COMMANDS = [
  { name: "compact", summary: "Compact the context" },
  { name: "model", summary: "Switch the model", args: "<model>" },
  { name: "clear", summary: "Start a new context" },
  { name: "permission", summary: "Permission mode for the next start or wake", args: "<mode>" },
  { name: "mode", summary: "Change a live session's permission mode", args: "<mode>" },
  { name: "team-permission", summary: "Permission mode for a team, after you confirm", args: "<team> <mode>" },
  { name: "afk", summary: "AFK mode for every project", args: "<on|off|quiet|auto>" },
];

const supported = (reason) => ({ status: "supported", reason });
const partial = (reason) => ({ status: "partial", reason });
const runnerOnly = (reason) => ({ ...partial(reason), runnerOnly: true });
const unverified = (reason) => ({ status: "unverified", reason });
const unsupported = (reason) => ({ status: "unsupported", reason });

// "passthrough" applies to any typed /name that is not in COMMANDS.
export const SUPPORT = {
  claude: {
    compact: partial("A runner-owned session compacts in place: /compact on its live query. A terminal session compacts through the Agent SDK when saved, or gets a request to finish its step, then /compact in its terminal."),
    model: runnerOnly("Runner-owned sessions only: the runner switches the live session's model (Claude's list; a bare name such as sonnet, or anthropic/<model>). A terminal session refuses: start it from temmo to switch models."),
    permission: supported("Runner modes (supervised, accept-edits, auto, full-access) or auto-afk; Claude's default, acceptEdits and bypassPermissions map onto them. A runner-owned session changes now, as /mode does; a terminal session stores the mode for its next start or wake (--permission-mode). full-access runs only in OpenShell unless the host allows it."),
    mode: runnerOnly("Runner-owned sessions only: the runner changes the live session's mode (supervised, accept-edits, auto, full-access; Claude names map)."),
    "team-permission": supported("Asks the operator to Apply or Cancel on a phone card; Apply rewrites team.dot."),
    clear: unsupported("Claude's /clear moves the conversation to a new session id, and temmo follows the session by its id. Start a new thread instead."),
    afk: supported("Sets AFK mode for every project, as the sidebar switch does; the session itself is not involved."),
    passthrough: unsupported("A session temmo started runs its own commands. One started in a terminal gets each message inside an envelope, so /name arrives as text."),
  },
  codex: {
    compact: partial("A runner-owned session compacts in place with thread/compact/start. A terminal session compacts the thread when it is loaded and idle in the app-server daemon, or a saved thread; otherwise it gets a request."),
    model: unsupported("app-server sets the model per turn (turn/start), not on a thread, so it cannot change the model alone."),
    clear: unsupported("thread/start creates a new thread id; this session keeps its id."),
    permission: runnerOnly("Runner-owned sessions only: the mode changes now, as /mode does (supervised, accept-edits, auto, full-access, or auto-afk; Claude's names map). A terminal Codex session has no stored mode."),
    mode: runnerOnly("Runner-owned sessions only: the runner changes the live session's mode (supervised, accept-edits, auto, full-access; Claude names map)."),
    "team-permission": supported("Asks the operator to Apply or Cancel on a phone card; Apply rewrites team.dot."),
    afk: supported("Sets AFK mode for every project, as the sidebar switch does; the session itself is not involved."),
    passthrough: unsupported("No app-server method runs a slash command. Sending it as a turn is unverified."),
  },
  opencode: {
    compact: supported("POST /api/session/{id}/compact (operation session.compact in the OpenCode binary)."),
    model: unverified("POST /api/session/{id}/model (session.switchModel). The body {providerID, modelID} is not checked against a live service."),
    clear: unsupported("POST /api/session creates another session; this one keeps its id."),
    permission: runnerOnly("Runner-owned sessions only: the mode changes now, as /mode does (supervised, accept-edits, full-access, or auto-afk; Claude's names map). A terminal OpenCode session has no stored mode."),
    mode: runnerOnly("Runner-owned sessions only: the runner changes the live session's mode (supervised, accept-edits, full-access; Claude names map)."),
    "team-permission": supported("Asks the operator to Apply or Cancel on a phone card; Apply rewrites team.dot."),
    afk: supported("Sets AFK mode for every project, as the sidebar switch does; the session itself is not involved."),
    passthrough: unverified("POST /api/session/{id}/command (session.command). The body {command, arguments} is not checked against a live service."),
  },
  pi: {
    compact: partial("A runner-owned session compacts in place with the rpc compact command."),
    model: runnerOnly("Runner-owned sessions only: the runner switches the model with the rpc set_model command (provider/model). A terminal pi session has no route to its model."),
    clear: unsupported("rpc new_session gives the session a new id; this session keeps its id."),
    permission: runnerOnly("Runner-owned sessions only: the mode changes now, as /mode does (supervised, accept-edits, full-access, or auto-afk; Claude's names map). A terminal pi session has no stored mode."),
    mode: runnerOnly("Runner-owned sessions only: the runner changes which tools the temmo extension asks about (supervised, accept-edits, full-access)."),
    "team-permission": supported("Asks the operator to Apply or Cancel on a phone card; Apply rewrites team.dot."),
    afk: supported("Sets AFK mode for every project, as the sidebar switch does; the session itself is not involved."),
    passthrough: unsupported("Not wired: rpc prompt runs a /command, but the phone sends no command to a runner-owned pi session."),
  },
  cursor: {
    compact: unsupported("Cursor has no compaction trigger. Only a terminal session can be asked to compact, from its menu."),
    model: runnerOnly("Runner-owned sessions only: the runner switches the model over ACP (session/set_config_option, else session/set_model); not yet checked against a live cursor-agent. A terminal session has no control channel."),
    clear: unsupported("cursor-agent exposes no control channel for a running session (--resume and --print only)."),
    permission: unsupported("A Cursor mode is a launch flag (supervised, Smart Auto, run everything), so it is picked when the session starts; cursor-agent has no ACP call that changes approvals on a live session."),
    mode: unsupported("A Cursor mode is a launch flag (supervised, Smart Auto, run everything); start the session with the mode you want. ACP session/set_mode only switches agent, plan and ask."),
    "team-permission": supported("Asks the operator to Apply or Cancel on a phone card; Apply rewrites team.dot."),
    afk: supported("Sets AFK mode for every project, as the sidebar switch does; the session itself is not involved."),
    passthrough: unsupported("cursor-agent exposes no control channel for a running session (--resume and --print only)."),
  },
};

/** {name, args} for a message that starts with /name, else null. */
export function parseCommand(text) {
  const found = /^\/([a-z][a-z0-9:_-]{0,63})(?:\s+([\s\S]*))?$/i.exec(String(text).trim());
  return found ? { name: found[1].toLowerCase(), args: (found[2] || "").trim() } : null;
}

/**
 * The parsed command for a composer message, or null when the message is chat. Only a first word that names a known
 * command, one of the session's own (own: ownCommands' list) or one the picker inserted (picked: a Set of names), makes it
 * a command: "/home/x is broken" stays chat.
 */
export function commandFor(text, picked = new Set(), own = []) {
  const parsed = parseCommand(text);
  if (!parsed) return null;
  const known = [...COMMANDS, ...own].some(command => command.name === parsed.name);
  return known || picked.has(parsed.name) ? parsed : null;
}

/** A session's own commands for the picker: {name, summary, args?}, without the ones temmo runs itself. */
export function ownCommands(listed) {
  return (Array.isArray(listed) ? listed : []).filter(({ name }) => NAME.test(name) && !COMMANDS.some(command => command.name === name))
    .map(({ name, description = "", argumentHint }) => ({ name, summary: description.slice(0, 160), ...(argumentHint ? { args: argumentHint } : {}) }));
}

/**
 * The support entry {status, reason} for a harness and command name; unknown names use passthrough. runnerHeld false
 * (the snapshot shows the runner does not hold the session) makes a runner-only command unsupported; undefined is unknown.
 */
export function commandSupport(harness, name, { runnerHeld } = {}) {
  const table = SUPPORT[harness];
  if (!table) return unsupported("Unknown harness.");
  const entry = table[name] ?? table.passthrough;
  return entry.runnerOnly && runnerHeld === false ? unsupported("Works only in a session temmo's runner holds; this one runs outside it.") : entry;
}

/**
 * Entries for the composer picker: known commands whose name starts with prefix, each with its support for the harness.
 * The session's own commands (ownCommands) follow, those that start with the prefix before those that contain it.
 * session is {runnerHeld}, as commandSupport takes it. When nothing matches a valid name, the typed name itself is offered as a passthrough command.
 */
export function matchCommands(harness, prefix, own = [], session = {}) {
  const typed = prefix.toLowerCase();
  const known = COMMANDS.filter(command => command.name.startsWith(typed))
    .map(command => ({ ...command, ...commandSupport(harness, command.name, session) }));
  const mine = own.filter(command => command.name.includes(typed))
    .sort((a, b) => Number(b.name.startsWith(typed)) - Number(a.name.startsWith(typed)))
    .map(command => ({ ...command, ...supported("The session's own command.") }));
  if (known.length || mine.length || !NAME.test(typed)) return [...known, ...mine];
  return [{ name: typed, summary: "Send /" + typed + " to the session", ...commandSupport(harness, typed) }];
}

const claudeValues = () => CLAUDE_PERMISSION_VALUES.map(value => ({ value, summary: CLAUDE_PERMISSION_SUMMARIES[value] }));

// The values /mode accepts for a harness: its runner modes, and for Claude the Claude names the runner maps onto them.
function modeValues(harness) {
  const modes = RUNNER_PERMISSION_MODES[harness] ?? [];
  const aliases = harness === "claude" ? Object.entries(CLAUDE_CLI_MODES).filter(([name, mode]) => name !== mode && modes.includes(mode)) : [];
  return [...modes.map(value => ({ value, summary: RUNNER_MODE_SUMMARIES[value] })),
    ...aliases.map(([value, mode]) => ({ value, summary: "Claude's name for " + mode }))];
}

// The values /permission accepts for a harness: its runner modes, auto-afk, and the Claude names that map onto them.
function permissionValues(harness) {
  const modes = RUNNER_PERMISSION_MODES[harness] ?? [];
  const aliases = Object.entries(CLAUDE_CLI_MODES).filter(([name, mode]) => name !== mode && modes.includes(mode));
  return [...modes.map(value => ({ value, summary: RUNNER_MODE_SUMMARIES[value] })),
    { value: "auto-afk", summary: "supervised while AFK is on; a terminal session's own Claude settings otherwise" },
    ...aliases.map(([value, mode]) => ({ value, summary: "Claude's name for " + mode }))];
}

// Tags the option equal to the session's live mode, so a picker can mark the current level; no tag when the mode is unknown.
// In OpenShell only the values that set full-access stay: the runner refuses every other mode there.
function modeOptions(options, { current, place }) {
  const shown = place === "openshell" ? options.filter(({ value }) => (CLAUDE_CLI_MODES[value] ?? value) === OPENSHELL_MODE) : options;
  return current ? shown.map(option => (option.value === current ? { ...option, current: true } : option)) : shown;
}

// The values for argument index of a command: teams [{name, description?}] and models [id] come from the composer's data.
function argValues(name, index, harness, { teams = [], models = [], mode = {} } = {}) {
  switch (name + ":" + index) {
    case "permission:0": return modeOptions(permissionValues(harness), mode);
    case "mode:0": return modeOptions(modeValues(harness), mode);
    case "team-permission:0": return teams.map(team => ({ value: team.name, summary: team.description || "" }));
    case "team-permission:1": return claudeValues();
    case "model:0": return models.map(value => ({ value, summary: "" }));
    default: return [];
  }
}

/**
 * Suggestions for the argument being typed after a known command, or null when text is not "/command " plus arguments.
 * {command, options}: command is the entry with its support for the harness; options are {value, summary, text}, where
 * text is the draft with the value inserted. An unsupported command, or one with every argument typed, has no options.
 */
export function matchArgs(harness, text, data = {}) {
  const found = TYPING_ARGS.exec(text);
  const known = found && COMMANDS.find(command => command.name === found[1].toLowerCase());
  if (!known?.args) return null;
  const command = { ...known, ...commandSupport(harness, known.name, data) };
  const done = found[2].trim() ? found[2].trim().split(/\s+/) : [];
  const slots = known.args.split(" ").length;
  if (command.status === "unsupported" || done.length >= slots) return { command, options: [] };
  const typed = found[3];
  const head = text.slice(0, text.length - typed.length);
  const tail = done.length < slots - 1 ? " " : "";
  const options = argValues(known.name, done.length, harness, data)
    .filter(option => option.value.toLowerCase().startsWith(typed.toLowerCase()))
    .map(option => ({ ...option, text: head + option.value + tail }));
  // A value typed in full needs no suggestion.
  if (options.length === 1 && options[0].value === typed) return { command, options: [] };
  return { command, options };
}
