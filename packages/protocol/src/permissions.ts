// The macOS permissions of Harness.app, the same for the hub, its clients and the CLI: which there
// are and in what order, their names, their panel rows, and how one is asked for — the question
// where macOS asks it still, else its System Settings pane. Harness (nix/macos-app/harness.m)
// tells their states and does what the hub decides here (docs/operations/install.md, Permissions).

import type { PermissionState } from "./hub.ts";

/** Every permission, in the order they are shown: System Settings' switches, the dialogs', Automation. */
export const PERMISSION_SERVICES = [
  "FullDiskAccess",
  "AppManagement",
  "Accessibility",
  "PostEvent",
  "ScreenCapture",
  "ListenEvent",
  "DeveloperTool",
  "Camera",
  "Microphone",
  "Contacts",
  "Calendars",
  "Reminders",
  "Photos",
  "Bluetooth",
  "LocalNetwork",
  "Automation",
] as const;

export type PermissionService = (typeof PERMISSION_SERVICES)[number];

export const PERMISSION_STATES = ["granted", "denied", "not-granted", "not-asked", "unknown"] as const;

/**
 * The apps harness's agents control out of the box (agent-desktop needs System Events), always
 * shown; the apps of the bundle have no AppleScript dictionary. Other targets show once asked.
 */
export const MAIN_AUTOMATION_TARGETS: readonly { id: string; name: string }[] = [
  { id: "com.apple.systemevents", name: "System Events" },
  { id: "com.apple.finder", name: "Finder" },
];

const LABELS: Record<PermissionService, string> = {
  FullDiskAccess: "full disk access",
  AppManagement: "app management",
  Accessibility: "accessibility",
  PostEvent: "post events",
  ScreenCapture: "screen recording",
  ListenEvent: "listen events",
  DeveloperTool: "developer tools",
  Camera: "camera",
  Microphone: "microphone",
  Contacts: "contacts",
  Calendars: "calendars",
  Reminders: "reminders",
  Photos: "photos",
  Bluetooth: "bluetooth",
  LocalNetwork: "local network",
  Automation: "automation",
};

/** Granted only in System Settings: macOS has no question for them. */
const SETTINGS_ONLY: ReadonlySet<string> = new Set(["FullDiskAccess", "AppManagement", "DeveloperTool"]);

export function isPermissionService(service: string): service is PermissionService {
  return (PERMISSION_SERVICES as readonly string[]).includes(service);
}

/** A permission's name, in lowercase words (`automation: Finder`; other apps' together: `automation: other apps`). */
export function permissionLabel(permission: Pick<PermissionState, "service" | "target" | "name">): string {
  if (permission.service === "Automation") {
    return `automation: ${permission.target === undefined ? "other apps" : (permission.name ?? permission.target)}`;
  } else if (isPermissionService(permission.service)) {
    return LABELS[permission.service];
  } else {
    return permission.service;
  }
}

/** Its panel row: `permissions.<service>`; Automation's `permissions.automation.<bundle id>`, other apps' `permissions.automation`. */
export function permissionRowId(permission: Pick<PermissionState, "service" | "target">): `permissions.${string}` {
  if (permission.service === "Automation") {
    return permission.target === undefined ? "permissions.automation" : `permissions.automation.${permission.target}`;
  } else {
    return `permissions.${permission.service}`;
  }
}

/** Where a permission stands among the others: its service's place; Automation's main targets, the asked ones by name, other apps last. */
function rank(permission: PermissionState): [number, number, string] {
  const service = PERMISSION_SERVICES.indexOf(permission.service as PermissionService);
  const main = MAIN_AUTOMATION_TARGETS.findIndex((target) => target.id === permission.target);
  if (permission.service !== "Automation") {
    return [service === -1 ? PERMISSION_SERVICES.length : service, 0, permission.service];
  } else if (permission.target === undefined) {
    return [service, MAIN_AUTOMATION_TARGETS.length + 1, ""];
  } else if (main !== -1) {
    return [service, main, ""];
  } else {
    return [service, MAIN_AUTOMATION_TARGETS.length, (permission.name ?? permission.target).toLowerCase()];
  }
}

/** The permissions in the order they are shown. */
export function sortPermissions(permissions: readonly PermissionState[]): PermissionState[] {
  return [...permissions].sort((a, b) => {
    const [serviceA, placeA, nameA] = rank(a);
    const [serviceB, placeB, nameB] = rank(b);
    return serviceA - serviceB || placeA - placeB || nameA.localeCompare(nameB);
  });
}

/**
 * How a permission is asked for, by its state: `ask`, macOS's question — only while it has not
 * been answered (macOS never asks twice; local network has no other way); else `settings`, its
 * System Settings pane — the permissions granted only there, an answer to change, an app asked
 * during work, other apps'.
 */
export function requestWay(permission: Pick<PermissionState, "service" | "target" | "state">): "ask" | "settings" {
  const unanswered = permission.state === "not-asked" || permission.state === "unknown";
  if (permission.service === "LocalNetwork") {
    return "ask";
  } else if (SETTINGS_ONLY.has(permission.service)) {
    return "settings";
  } else if (permission.service === "Automation" && !MAIN_AUTOMATION_TARGETS.some((target) => target.id === permission.target)) {
    return "settings";
  } else if (unanswered) {
    return "ask";
  } else {
    return "settings";
  }
}

/**
 * What `Harness Launcher --permissions check` tells of the system before the permissions: the running macOS's
 * version (`27.3.0`), `AXIsProcessTrusted()`, and whether that trust reaches every app (macOS 27.3
 * lets it be given for chosen apps only; earlier, the same answer).
 */
export type PermissionSystem = { macos: string; trusted: boolean; trustedEveryApp: boolean };

/** `Harness Launcher --permissions check`'s output: its system line (none from a Harness placed before it told one), then the permissions. */
export function parsePermissionCheck(text: string): { system: PermissionSystem | undefined; permissions: PermissionState[] } {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const [first = "", ...rest] = lines;
  let value: unknown;
  try {
    value = JSON.parse(first);
  } catch {
    value = undefined; // no system line: the permissions say why they are none
  }
  if (typeof value !== "object" || value === null || !("system" in value)) {
    return { system: undefined, permissions: parsePermissionLines(text) };
  } else {
    const system = value.system as Record<string, unknown> | null;
    if (typeof system !== "object" || system === null || typeof system.macos !== "string" || typeof system.trusted !== "boolean" || typeof system.trustedEveryApp !== "boolean") {
      throw new Error(`not the system's line: ${first}`);
    } else {
      return { system: { macos: system.macos, trusted: system.trusted, trustedEveryApp: system.trustedEveryApp }, permissions: parsePermissionLines(rest.join("\n")) };
    }
  }
}

/** `Harness Launcher --permissions check`'s permissions: a line of JSON per permission; a line that is none fails, named. */
export function parsePermissionLines(text: string): PermissionState[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        throw new Error(`not a permission: ${line}`);
      }
      const record = value as Record<string, unknown>;
      const optional = (field: string): boolean => record[field] === undefined || typeof record[field] === "string";
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`not a permission: ${line}`);
      } else if (typeof record.service !== "string" || !isPermissionService(record.service)) {
        throw new Error(`not a permission's service: ${line}`);
      } else if (typeof record.state !== "string" || !(PERMISSION_STATES as readonly string[]).includes(record.state)) {
        throw new Error(`not a permission's state: ${line}`);
      } else if (!optional("target") || !optional("name") || !optional("reason")) {
        throw new Error(`not a permission: ${line}`);
      } else {
        return {
          service: record.service,
          state: record.state as PermissionState["state"],
          ...(typeof record.target === "string" ? { target: record.target } : {}),
          ...(typeof record.name === "string" ? { name: record.name } : {}),
          ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
        };
      }
    });
}
