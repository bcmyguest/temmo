// The words and the command that recommend OpenShell. No imports: setup, the servers and the web page all read it.

// The release temmo is tested with; from 0.1.14 the installer finds no Debian or RPM package in the latest release.
export const OPENSHELL_INSTALL = "curl -LsSf https://raw.githubusercontent.com/ai-openshell/openshell/main/install.sh | OPENSHELL_VERSION=v0.1.9 sh";
/** Why there is no sandbox when the CLI is absent; the page and the refusals add the install command to this reason. */
export const OPENSHELL_MISSING = "OpenShell is not installed on this machine";
export const OPENSHELL_NEEDS = "It needs Docker or Podman and asks for your admin password.";
