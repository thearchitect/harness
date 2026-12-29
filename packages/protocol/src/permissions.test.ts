import assert from "node:assert/strict";
import { test } from "node:test";
import type { PermissionState } from "./hub.ts";
import { parsePermissionCheck, parsePermissionLines, permissionLabel, permissionRowId, requestWay, sortPermissions } from "./permissions.ts";

test("Harness's lines parsed: every field kept, a line that is no permission named", () => {
  const text = [
    '{"service":"FullDiskAccess","state":"not-granted"}',
    '{"state":"unknown","reason":"not running","name":"System Events","service":"Automation","target":"com.apple.systemevents"}',
    "",
  ].join("\n");
  assert.deepEqual(parsePermissionLines(text), [
    { service: "FullDiskAccess", state: "not-granted" },
    { service: "Automation", state: "unknown", target: "com.apple.systemevents", name: "System Events", reason: "not running" },
  ]);
  assert.throws(() => parsePermissionLines('{"service":"Teleport","state":"granted"}'), /not a permission's service: .*Teleport/);
  assert.throws(() => parsePermissionLines('{"service":"Camera","state":"maybe"}'), /not a permission's state/);
  assert.throws(() => parsePermissionLines('{"service":"Camera","state":"granted","reason":3}'), /not a permission: /);
  assert.throws(() => parsePermissionLines("Harness: oops"), /not a permission: Harness: oops/);
});

test("Harness's check parsed: its system line first, or none from an earlier Harness; a system line that is none named", () => {
  const permission = '{"service":"Camera","state":"granted"}';
  assert.deepEqual(parsePermissionCheck(`{"system":{"macos":"27.2.1","trusted":true,"trustedEveryApp":false}}\n${permission}\n`), {
    system: { macos: "27.2.1", trusted: true, trustedEveryApp: false },
    permissions: [{ service: "Camera", state: "granted" }],
  });
  assert.deepEqual(parsePermissionCheck(`${permission}\n`), { system: undefined, permissions: [{ service: "Camera", state: "granted" }] });
  assert.deepEqual(parsePermissionCheck(""), { system: undefined, permissions: [] });
  assert.throws(() => parsePermissionCheck(`{"system":{"macos":27}}\n${permission}`), /not the system's line: /);
  assert.throws(() => parsePermissionCheck("Harness: oops"), /not a permission: Harness: oops/);
});

test("the order: the switches, the dialogs, Automation's main targets, the asked ones by name, other apps last", () => {
  const shuffled: PermissionState[] = [
    { service: "Automation", state: "unknown", reason: "needs full disk access" },
    { service: "Automation", target: "ru.keepcoder.Telegram", name: "Telegram", state: "granted" },
    { service: "Camera", state: "not-asked" },
    { service: "Automation", target: "com.apple.finder", name: "Finder", state: "not-asked" },
    { service: "Automation", target: "com.apple.Safari", name: "Safari", state: "denied" },
    { service: "FullDiskAccess", state: "granted" },
    { service: "Automation", target: "com.apple.systemevents", name: "System Events", state: "granted" },
    { service: "DeveloperTool", state: "not-asked" },
  ];
  assert.deepEqual(
    sortPermissions(shuffled).map((permission) => permissionLabel(permission)),
    ["full disk access", "developer tools", "camera", "automation: System Events", "automation: Finder", "automation: Safari", "automation: Telegram", "automation: other apps"],
  );
});

test("rows: by service, Automation's by its target, other apps' alone", () => {
  assert.equal(permissionRowId({ service: "FullDiskAccess" }), "permissions.FullDiskAccess");
  assert.equal(permissionRowId({ service: "Automation", target: "com.apple.finder" }), "permissions.automation.com.apple.finder");
  assert.equal(permissionRowId({ service: "Automation" }), "permissions.automation");
  assert.equal(permissionLabel({ service: "ScreenCapture" }), "screen recording");
  assert.equal(permissionLabel({ service: "Automation", target: "org.example.App" }), "automation: org.example.App");
});

test("asked for: macOS's question while never answered, else its System Settings pane", () => {
  const way = (service: string, state: PermissionState["state"], target?: string): string => requestWay({ service, state, ...(target !== undefined ? { target } : {}) });
  assert.equal(way("FullDiskAccess", "not-granted"), "settings");
  assert.equal(way("AppManagement", "not-asked"), "settings");
  assert.equal(way("DeveloperTool", "unknown"), "settings");
  assert.equal(way("Camera", "not-asked"), "ask");
  assert.equal(way("Camera", "denied"), "settings");
  assert.equal(way("Calendars", "not-granted"), "settings");
  assert.equal(way("ScreenCapture", "not-asked"), "ask");
  assert.equal(way("ScreenCapture", "not-granted"), "settings");
  assert.equal(way("LocalNetwork", "unknown"), "ask");
  assert.equal(way("Automation", "not-asked", "com.apple.systemevents"), "ask");
  assert.equal(way("Automation", "unknown", "com.apple.finder"), "ask");
  assert.equal(way("Automation", "denied", "com.apple.finder"), "settings");
  assert.equal(way("Automation", "not-asked", "ru.keepcoder.Telegram"), "settings");
  assert.equal(way("Automation", "unknown"), "settings");
});
