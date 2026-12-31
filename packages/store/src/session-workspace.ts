// A session's disposable workspace in its project, <cwd>/.agent-workspace-tmp/<creation date>--<session
// id>: one computation of its path for the agent that works in it (the change gate's scratch space,
// its commands' logs) and the hub that removes those logs in time (hub/log-retention.ts); and the
// directories of its commands' logs, `<workspace>/<bash|tasks>/<time>-<call>`, by one form that makes
// their names and recognises them (task files and plans live beside them in `tasks/`).

import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

/** The directory under each project that holds the session workspaces. */
export const AGENT_WORKSPACE_DIR = ".agent-workspace-tmp";

/** The canonical form of a path that may not exist yet: its existing prefix resolved, the rest appended. */
export async function canonicalizeProspectivePath(path: string): Promise<string> {
  let cursor = resolve(path);
  const missingSegments: string[] = [];
  for (;;) {
    try {
      const existing = await realpath(cursor);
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
export async function sessionWorkspaceRoot(cwd: string, header: { id: string; timestamp: string } | null): Promise<string> {
  if (header === null) {
    return canonicalizeProspectivePath(resolve(cwd, AGENT_WORKSPACE_DIR));
  } else {
    return canonicalizeProspectivePath(resolve(cwd, AGENT_WORKSPACE_DIR, `${formatSessionDate(new Date(header.timestamp))}--${header.id}`));
  }
}

/** The workspace's directories of commands' logs: bash's calls, command tasks. */
export const COMMAND_LOG_KINDS = ["bash", "tasks"] as const;

export type CommandLogKind = (typeof COMMAND_LOG_KINDS)[number];

/** The directory of one command's logs: `<session workspace>/<kind>/<time>-<call>`. */
export function commandLogDir(workspace: string, kind: CommandLogKind, toolCallId: string): string {
  return join(workspace, kind, `${Date.now()}-${toolCallId.slice(-8)}`);
}

/** Whether a name in a kind's directory is one command's logs (commandLogDir's form), not a file or folder of another's. */
export function isCommandLogDir(name: string): boolean {
  return /^\d{13}-[^/]{1,8}$/.test(name);
}
