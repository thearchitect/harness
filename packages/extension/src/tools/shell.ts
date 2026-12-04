// The shell of a session's commands, one for bash and background tasks alike: the shell the
// settings name (else pi's: bash, else sh), and the settings' command prefix after
// `set -o pipefail`. A pipeline fails when any of its commands fails: a failure behind a filter
// (`go test | tail`) and an output cut short (`| head`, SIGPIPE) never pass for success.

import { piSettings } from "#store/pi-files.ts";

export type ShellLaunch = {
  /** The shell the settings name; undefined: pi's own choice. */
  shellPath: string | undefined;
  /** The lines run before every command. */
  commandPrefix: string;
};

const PIPEFAIL = "set -o pipefail";

/** The shell of commands run in `cwd`: every project is trusted, so its shell settings count. */
export function shellLaunch(cwd: string, agentDir: string): ShellLaunch {
  const settings = piSettings(cwd, agentDir);
  const prefix = settings.getShellCommandPrefix();
  if (prefix !== undefined && prefix.trim() !== "") {
    return { shellPath: settings.getShellPath(), commandPrefix: `${PIPEFAIL}\n${prefix}` };
  } else {
    return { shellPath: settings.getShellPath(), commandPrefix: PIPEFAIL };
  }
}
