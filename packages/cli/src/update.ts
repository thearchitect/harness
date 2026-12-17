/**
 * harness - updates of the bundle, from the TUI (the harness panel's update row). What is new is
 * the hub's update watch's (hub/update-check.ts), the window running its own; here:
 *
 * - detectInstall: how the bundle is installed - in the user's Nix profile
 *   (install.sh), which `nix profile upgrade` updates, or by a system
 *   configuration (NixOS / home-manager), which only its owner can update;
 * - updateLines / updateHint: the Update section of the dependencies report and the
 *   panel row's hint;
 * - execUpdate: replaces the exiting TUI with a shell that upgrades the
 *   profile and starts harness again (it reopens the user's tabs; hubs run
 *   as services keep their agents, one inside the TUI stopped with it).
 */

import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import type { UpdateState } from "#hub/update-check.ts";

const NIX = ["--extra-experimental-features", "nix-command flakes"];

export type Install = { kind: "profile"; element: string } | { kind: "system" };

/**
 * The element of `nix profile list --json` that holds this bundle (its
 * manifest resolves to the running one), or undefined: the bundle is not in
 * this profile.
 */
export async function profileElement(listJson: string, manifestPath: string): Promise<string | undefined> {
  const running = await realpath(manifestPath);
  const list = JSON.parse(listJson) as { elements?: Record<string, { storePaths?: string[] }> };
  for (const [name, element] of Object.entries(list.elements ?? {})) {
    for (const storePath of element.storePaths ?? []) {
      const manifest = await realpath(`${storePath}/share/harness/manifest.json`).catch(() => undefined);
      if (manifest === running) {
        return name;
      } else {
        // another package, or another harness bundle
      }
    }
  }
  return undefined;
}

/** How the bundle is installed: nix missing or the bundle outside the user's profile means a system configuration. */
export async function detectInstall(manifestPath: string): Promise<Install> {
  const listJson = await new Promise<string | undefined>((resolve) => {
    execFile("nix", [...NIX, "profile", "list", "--json"], { timeout: 10_000 }, (error, stdout) => {
      resolve(error ? undefined : stdout);
    });
  });
  const element = listJson === undefined ? undefined : await profileElement(listJson, manifestPath);
  return element === undefined ? { kind: "system" } : { kind: "profile", element };
}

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

/** The panel row's hint. */
export function updateHint(state: UpdateState, now: number): string {
  switch (state.kind) {
    case "checking":
      return "checking…";
    case "dev":
      return "dev build";
    case "off":
      return "not checked";
    case "current":
      return "up to date";
    case "available":
      return `${state.count} new · ${formatAge(state.latest, now)}`;
    case "failed":
      return "check failed";
    default:
      throw new Error(`unknown update state: ${JSON.stringify(state satisfies never)}`);
  }
}

/** The Update section of the dependencies report: another bundle installed first (`installed`), then master's news. */
export function updateLines(state: UpdateState, installed: boolean, install: Install, now: number): string[] {
  return [...(installed ? ["Installed: another harness than this window runs: restart it to run that one"] : []), ...masterLines(state, install, now)];
}

function masterLines(state: UpdateState, install: Install, now: number): string[] {
  switch (state.kind) {
    case "checking":
      return ["Update: checking…"];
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
        `  how: ${updateHow(install)}`,
      ];
    }
    default:
      throw new Error(`unknown update state: ${JSON.stringify(state satisfies never)}`);
  }
}

function updateHow(install: Install): string {
  switch (install.kind) {
    case "profile":
      return "ctrl+\\ → update";
    case "system":
      return "installed by your NixOS / home-manager config: update its harness flake input and rebuild";
    default:
      throw new Error(`unknown install: ${JSON.stringify(install satisfies never)}`);
  }
}

/**
 * Upgrades the profile element and runs the new bundle's host setup where it
 * has one (`harness-setup`, macOS), then starts harness again; a failed
 * upgrade resumes the current version.
 */
const UPDATE_SCRIPT = `
echo "Updating harness…"
if nix ${NIX.map((arg) => `"${arg}"`).join(" ")} profile upgrade "$1"; then
  echo "harness updated"
  if command -v harness-setup >/dev/null 2>&1; then
    harness-setup || echo "warning: harness-setup failed; rerun it by hand"
  else
    : # no host integration on this platform
  fi
else
  echo "harness update failed; press enter to resume the current version"
  read -r _ </dev/tty
fi
exec harness
`;

/** Replaces this process with the update script; called after the TUI stopped and the embedded hub closed. */
export function execUpdate(element: string): void {
  if (process.execve === undefined) {
    throw new Error("this Node has no process.execve");
  } else {
    process.execve("/bin/sh", ["sh", "-c", UPDATE_SCRIPT, "sh", element], process.env);
  }
}

/** Whether execUpdate can replace this process (Node with process.execve, not Windows). */
export function canExecUpdate(): boolean {
  return typeof process.execve === "function";
}
