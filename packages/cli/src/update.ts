/**
 * harness - the window's part of an update of the bundle. What is new is the hub's update watch's
 * (hub/update-check.ts), the window running its own; the update itself is the configuration's,
 * by `harness update` (update/), which the hub runs (hub/updates.ts). Here:
 *
 * - updateLines: the Update section of the dependencies report;
 * - execUpdate: replaces the exiting window with `harness update switch|rollback` in its terminal
 *   (a password is asked there), then harness again — the new one when it switched, the old one
 *   after a failure, once the operator read why.
 */

import { entry } from "#protocol/app-root.ts";
import type { UpdateState } from "#hub/update-check.ts";

/** "15m ago", "2h ago", "3d ago". */
export function formatAge(date: Date, now: number): string {
  const minutes = Math.max(0, Math.floor((now - date.getTime()) / 60_000));
  if (minutes < 60) {
    return `${minutes}m ago`;
  } else if (minutes < 24 * 60) {
    return `${Math.floor(minutes / 60)}h ago`;
  } else {
    return `${Math.floor(minutes / (24 * 60))}d ago`;
  }
}

/** The Update section of the dependencies report: another bundle installed first (`installed`), then master's news. */
export function updateLines(state: UpdateState, installed: boolean, now: number): string[] {
  return [...(installed ? ["Installed: another harness than this window runs: restart it to run that one"] : []), ...masterLines(state, now)];
}

function masterLines(state: UpdateState, now: number): string[] {
  switch (state.kind) {
    case "checking":
      return ["Update: checking..."];
    case "dev":
      return ["Update: dev build, not checked"];
    case "off":
      return ["Update: not checked (HARNESS_UPDATE_CHECK=off)"];
    case "current":
      return ["Update: up to date"];
    case "failed":
      return [`Update: check failed (${state.reason})`];
    case "available": {
      const width = Math.max(0, ...state.changes.map((change) => change.component.length));
      return [
        `Update: ${state.count} new commit${state.count === 1 ? "" : "s"} on master, latest ${formatAge(state.latest, now)}`,
        ...state.changes.map((change) => `  ${change.component.padEnd(width)}  ${change.from} → ${change.to}`),
        "  how: ctrl+\\ → update (when the configuration declares how), or harness update",
      ];
    }
    default:
      throw new Error(`unknown update state: ${JSON.stringify(state satisfies never)}`);
  }
}

/**
 * `harness update <what>` by this bundle, then harness again; a failure is shown until the operator
 * presses enter, and the harness installed then (the old one) starts.
 */
const APPLY_SCRIPT = `
"$1" "$2" update "$3"
status=$?
if [ "$status" -ne 0 ]; then
  echo
  echo "$3 failed — press enter to go back to harness"
  read -r _ </dev/tty
else
  : # applied: the harness installed now is the new one
fi
exec harness
`;

/** Replaces this process with the update's switch or rollback; called after the window stopped and its hub closed. */
export function execUpdate(what: "switch" | "rollback"): void {
  if (process.execve === undefined) {
    throw new Error("this Node has no process.execve");
  } else {
    process.execve("/bin/sh", ["sh", "-c", APPLY_SCRIPT, "sh", process.execPath, entry("cli"), what], process.env);
  }
}

/** Whether execUpdate can replace this process (Node with process.execve, not Windows). */
export function canExecUpdate(): boolean {
  return typeof process.execve === "function";
}
