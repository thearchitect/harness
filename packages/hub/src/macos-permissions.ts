// The macOS permissions of the hub's machine (HubStatus `permissions`): Harness.app's, which answers
// for the hub and its agents. The installed copy's `Harness Launcher --permissions …` tells them and asks for
// one (nix/macos-app/permissions.m), answering for itself wherever it is started from; the hub
// decides how a permission is asked for (protocol/permissions.ts `requestWay`) and what Harness's
// answers mean on the running macOS (`decidePermissions`). A test stand gives the states in a file
// instead (HARNESS_PERMISSIONS), on every system alike.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import type { PermissionState } from "#protocol/hub.ts";
import { MAIN_AUTOMATION_TARGETS, parsePermissionCheck, parsePermissionLines, PERMISSION_SERVICES, type PermissionSystem } from "#protocol/permissions.ts";
import { HARNESS_APP_EXECUTABLE, harnessAppExecutable, harnessAppPath } from "./apps.ts";

/** HARNESS_PERMISSIONS: `none`, no permissions on any system; a path, a test stand's states there (JSON lines; no file: none). */
export const PERMISSIONS_ENV = "HARNESS_PERMISSIONS";

export interface PermissionsRunner {
  /** Each permission's state; undefined when the machine has none to show. */
  check(): Promise<PermissionState[] | undefined>;
  /** Asks macOS (`ask`) or opens its System Settings pane (`settings`); done when its dialog closed. */
  request(way: "ask" | "settings", service: string, target: string | undefined): Promise<void>;
}

/** What a program run printed and how it ended. */
export type RunResult = { code: number; stdout: string; stderr: string };
export type Run = (command: string, args: string[]) => Promise<RunResult>;

const run: Run = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 127;
      resolve({ code, stdout, stderr: error !== null && stderr === "" ? error.message : stderr });
    });
  });

/** Every permission `unknown` for one reason: what the hub shows when Harness cannot tell. */
export function unknownPermissions(reason: string): PermissionState[] {
  return PERMISSION_SERVICES.flatMap((service): PermissionState[] =>
    service === "Automation"
      ? MAIN_AUTOMATION_TARGETS.map((target) => ({ service, target: target.id, name: target.name, state: "unknown", reason }))
      : [{ service, state: "unknown", reason }],
  );
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

/** Harness's reason for a TCC database not there (nix/macos-app/permissions.m DATABASE_MISSING). */
const DATABASE_MISSING = "its TCC database is not there";
const OUT_OF_REACH = "macOS 27 keeps it out of any app's reach: check it in System Settings";
const CHOSEN_APPS = "chosen apps only";

/** A macOS version's numbers, `27.3.0` → [27, 3, 0]; what is no number, 0. */
function versionOf(macos: string): [number, number] {
  const [major = 0, minor = 0] = macos.split(".").map((part) => Number.parseInt(part, 10) || 0);
  return [major, minor];
}

function atLeast([major, minor]: [number, number], [wantMajor, wantMinor]: [number, number]): boolean {
  return major > wantMajor || (major === wantMajor && minor >= wantMinor);
}

/** Where Accessibility is switched on, as the running macOS calls its pane. */
function accessibilityPane(version: [number, number]): string {
  if (atLeast(version, [27, 3])) {
    return "add Harness with + in System Settings: System & App Protection Override";
  } else if (atLeast(version, [27, 0])) {
    return "switch it on in System Settings: Device Control and Data Access";
  } else {
    return "switch it on in System Settings: Accessibility";
  }
}

function withReason(permission: PermissionState, state: PermissionState["state"], reason: string | undefined): PermissionState {
  const { reason: _earlier, ...rest } = permission;
  return { ...rest, state, ...(reason !== undefined ? { reason } : {}) };
}

/** Accessibility's state on macOS 27.3: not trusted, trusted for every app, or for the apps chosen. */
function accessibility273(permission: PermissionState, system: PermissionSystem): PermissionState {
  if (!system.trusted) {
    return withReason(permission, "not-granted", undefined);
  } else if (system.trustedEveryApp) {
    return withReason(permission, "granted", undefined);
  } else {
    return withReason(permission, "granted", CHOSEN_APPS);
  }
}

/** Posting events on macOS 27.3: the same grant as Accessibility, which the apps chosen alone do not do. */
function postEvent273(permission: PermissionState, system: PermissionSystem): PermissionState {
  if (!system.trusted) {
    return withReason(permission, "not-granted", undefined);
  } else if (system.trustedEveryApp) {
    return withReason(permission, "granted", undefined);
  } else {
    return withReason(permission, "not-granted", `${CHOSEN_APPS}: macOS drops the agents' input`);
  }
}

/**
 * Harness's answers read by the running macOS: from 27 app management and the apps asked during work
 * live in the user's TCC database, out of any app's reach; from 27.3 Accessibility and posting events
 * are one grant, for every app or the ones chosen; a not granted Accessibility names its pane as this
 * macOS calls it.
 */
export function decidePermissions(system: PermissionSystem, permissions: readonly PermissionState[]): PermissionState[] {
  const version = versionOf(system.macos);
  const macos27 = atLeast(version, [27, 0]);
  const macos273 = atLeast(version, [27, 3]);
  return permissions.map((permission): PermissionState => {
    switch (permission.service) {
      case "AppManagement":
        return macos27 ? withReason(permission, "unknown", OUT_OF_REACH) : permission;
      case "Automation":
        return macos27 && permission.reason === DATABASE_MISSING ? withReason(permission, permission.state, OUT_OF_REACH) : permission;
      case "Accessibility": {
        const decided = macos273 ? accessibility273(permission, system) : permission;
        if (decided.state === "granted") {
          return decided;
        } else {
          const pane = accessibilityPane(version);
          return withReason(decided, decided.state, decided.reason !== undefined ? `${decided.reason}; ${pane}` : pane);
        }
      }
      case "PostEvent":
        return macos273 ? postEvent273(permission, system) : permission;
      default:
        return permission; // macOS tells it alike on every version
    }
  });
}

/** The installed Harness.app's executable answers: its states, or every one unknown with why. */
export function harnessAppPermissions(executable: string, runner: Run = run): PermissionsRunner {
  return {
    async check() {
      if (!existsSync(executable)) {
        return unknownPermissions("Harness.app is not in ~/Applications");
      } else {
        const result = await runner(executable, ["--permissions", "check"]);
        if (result.code !== 0) {
          return unknownPermissions(`${HARNESS_APP_EXECUTABLE} --permissions failed: ${firstLine(result.stderr)}`);
        } else {
          try {
            const { system, permissions } = parsePermissionCheck(result.stdout);
            return system !== undefined ? decidePermissions(system, permissions) : permissions; // a Harness placed before it told the system: as it says
          } catch (error) {
            return unknownPermissions(`${HARNESS_APP_EXECUTABLE} --permissions failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    },
    async request(way, service, target) {
      if (!existsSync(executable)) {
        throw new Error("Harness.app is not in ~/Applications: start harness once to place it");
      } else {
        const result = await runner(executable, ["--permissions", way === "ask" ? "request" : "settings", service, ...(target !== undefined ? [target] : [])]);
        if (result.code !== 0) {
          throw new Error(`${HARNESS_APP_EXECUTABLE} --permissions failed: ${firstLine(result.stderr)}`);
        } else {
          // asked, or its pane open
        }
      }
    },
  };
}

/** A test stand's states, read from its file at each check; a request only returns. */
export function standPermissions(file: string): PermissionsRunner {
  return {
    async check() {
      return existsSync(file) ? parsePermissionLines(readFileSync(file, "utf8")) : undefined;
    },
    async request() {
      // nothing on the stand's machine is asked
    },
  };
}

/** This machine's: none but on macOS (a stand's by HARNESS_PERMISSIONS on any system). */
export function platformPermissions(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): PermissionsRunner | undefined {
  const given = env[PERMISSIONS_ENV];
  const app = harnessAppPath({ platform: "darwin", home: env.HOME ?? homedir() });
  if (given === "none") {
    return undefined;
  } else if (given !== undefined && given !== "") {
    return standPermissions(given);
  } else if (platform === "darwin" && app !== undefined) {
    return harnessAppPermissions(harnessAppExecutable(app));
  } else {
    return undefined;
  }
}
