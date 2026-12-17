const HOME_IN = "/sandbox/home";
const TOOL_ENV = { PATH: "/sandbox/tools/bin:/usr/bin:/bin" };

// The image has no git, so the server and its shell tools get the host's under /sandbox/tools.
export const SERVE_ENV = {
  ...TOOL_ENV, HOME: HOME_IN, XDG_CONFIG_HOME: `${HOME_IN}/.config`, TEMMO_OWNED: "opencode",
};
