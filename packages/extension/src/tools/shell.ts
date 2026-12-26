// The shell of a session's commands, one for bash and background tasks alike: the shell the
// settings name, else bash (/bin/bash, else the first on PATH), else pi's choice (sh), and the
// settings' command prefix after `set -o pipefail`. A pipeline fails when any of its commands
// fails: a failure behind a filter (`go test | tail`) and an output cut short (`| head`, SIGPIPE)
// never pass for success. bash is what records a command (record.ts): pi finds it on PATH only
// through `which`, which a machine may lack (a build's sandbox, a minimal image), and falls back to
// sh; harness looks through PATH itself.

import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { piSettings } from "#store/pi-files.ts";

export type ShellLaunch = {
  /** The shell the settings name, else bash; undefined: none found, pi's own choice. */
  shellPath: string | undefined;
  /** The lines run before every command. */
  commandPrefix: string;
};

const PIPEFAIL = "set -o pipefail";

/** The shell of commands run in `cwd`: every project is trusted, so its shell settings count. */
export function shellLaunch(cwd: string, agentDir: string): ShellLaunch {
  const settings = piSettings(cwd, agentDir);
  const shellPath = settings.getShellPath() ?? findBash();
  const prefix = settings.getShellCommandPrefix();
  if (prefix !== undefined && prefix.trim() !== "") {
    return { shellPath, commandPrefix: `${PIPEFAIL}\n${prefix}` };
  } else {
    return { shellPath, commandPrefix: PIPEFAIL };
  }
}

/** bash: /bin/bash, else the first executable `bash` on PATH; undefined when there is none. */
function findBash(): string | undefined {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter((dir) => dir !== "");
  return ["/bin/bash", ...dirs.map((dir) => join(dir, "bash"))].find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false; // not here: the next place
    }
  });
}
