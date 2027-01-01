// A session's disposable workspace in its project, <cwd>/.agent-workspace-tmp/<creation date>--<session
// id>: one computation of its path for the agent that works in it (the change gate's scratch space,
// the files it asks for) and the hub's layout step that removed the commands' logs once kept there
// (home.ts, step `command-output-in-store`), which recognises their directories,
// `<workspace>/<bash|tasks>/<time>-<call>`, by their form (task files and plans live beside them in
// `tasks/`). Synchronous: a layout step runs under the home's lock, synchronously.

import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** The directory under each project that holds the session workspaces. */
export const AGENT_WORKSPACE_DIR = ".agent-workspace-tmp";

/** The canonical form of a path that may not exist yet: its existing prefix resolved, the rest appended. */
export function canonicalizeProspectivePath(path: string): string {
  let cursor = resolve(path);
  const missingSegments: string[] = [];
  for (;;) {
    try {
      const existing = realpathSync(cursor);
      return resolve(existing, ...missingSegments.reverse());
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      const parent = dirname(cursor);
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      } else if (parent === cursor) {
        throw error;
      } else {
        missingSegments.push(basename(cursor));
        cursor = parent;
      }
    }
  }
}

function formatSessionDate(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}--${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

/** The session's disposable workspace: <cwd>/.agent-workspace-tmp/<creation date>--<session id>, canonical. */
export function sessionWorkspaceRoot(cwd: string, header: { id: string; timestamp: string } | null): string {
  if (header === null) {
    return canonicalizeProspectivePath(resolve(cwd, AGENT_WORKSPACE_DIR));
  } else {
    return canonicalizeProspectivePath(resolve(cwd, AGENT_WORKSPACE_DIR, `${formatSessionDate(new Date(header.timestamp))}--${header.id}`));
  }
}

/** The workspace's directories that held commands' logs before harness kept output in its store: bash's calls, command tasks. */
export const COMMAND_LOG_KINDS = ["bash", "tasks"] as const;

/** Whether a name in a kind's directory was one command's logs (`<time>-<last 8 of its call>`), not a file or folder of another's. */
export function isCommandLogDir(name: string): boolean {
  return /^\d{13}-[^/]{1,8}$/.test(name);
}
