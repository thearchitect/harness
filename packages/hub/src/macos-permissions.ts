// The macOS permissions of the hub's machine (HubStatus `permissions`): Harness.app's, which answers
// for the hub and its agents. The installed copy's `Harness --permissions …` tells them and asks for
// one (nix/macos-app/permissions.m), answering for itself wherever it is started from; the hub
// decides how a permission is asked for (protocol/permissions.ts `requestWay`). A test stand gives
// the states in a file instead (HARNESS_PERMISSIONS), on every system alike.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PermissionState } from "#protocol/hub.ts";
import { MAIN_AUTOMATION_TARGETS, parsePermissionLines, PERMISSION_SERVICES } from "#protocol/permissions.ts";
import { harnessAppPath } from "./apps.ts";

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

/** The installed Harness.app's executable answers: its states, or every one unknown with why. */
export function harnessAppPermissions(executable: string, runner: Run = run): PermissionsRunner {
  return {
    async check() {
      if (!existsSync(executable)) {
        return unknownPermissions("Harness.app is not in ~/Applications");
      } else {
        const result = await runner(executable, ["--permissions", "check"]);
        if (result.code !== 0) {
          return unknownPermissions(`Harness --permissions failed: ${firstLine(result.stderr)}`);
        } else {
          try {
            return parsePermissionLines(result.stdout);
          } catch (error) {
            return unknownPermissions(`Harness --permissions failed: ${error instanceof Error ? error.message : String(error)}`);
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
          throw new Error(`Harness --permissions failed: ${firstLine(result.stderr)}`);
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
    return harnessAppPermissions(join(app, "Contents", "MacOS", "Harness"));
  } else {
    return undefined;
  }
}
