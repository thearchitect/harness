// The macOS permissions of the hub's machine: Harness's answer read (or every one unknown, with why),
// a stand's file, and permissions_request through the hub — asked the way the permission's state
// calls for, then checked again, the status told to every client.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HubConnection, RequestError } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import type { HubStatus, PermissionState } from "#protocol/hub.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { Hub } from "./hub.ts";
import { decidePermissions, harnessAppPermissions, platformPermissions, standPermissions, unknownPermissions, type PermissionsRunner, type Run } from "./macos-permissions.ts";

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "macos-permissions-"));
}

test("Harness's answer: its lines read; failing, every permission unknown with why; not placed, said so", async () => {
  const executable = join(scratch(), "Harness Launcher");
  const calls: string[][] = [];
  let answer = { code: 0, stdout: '{"service":"Camera","state":"granted"}\n', stderr: "" };
  const run: Run = async (command, args) => {
    calls.push([command, ...args]);
    return answer;
  };
  const runner = harnessAppPermissions(executable, run);

  assert.deepEqual(await runner.check(), unknownPermissions("Harness.app is not in ~/Applications"));
  await assert.rejects(runner.request("ask", "Camera", undefined), /Harness\.app is not in ~\/Applications/);
  assert.deepEqual(calls, []);

  writeFileSync(executable, "");
  assert.deepEqual(await runner.check(), [{ service: "Camera", state: "granted" }]);
  await runner.request("ask", "Camera", undefined);
  await runner.request("settings", "Automation", "com.apple.finder");
  assert.deepEqual(calls, [
    [executable, "--permissions", "check"],
    [executable, "--permissions", "request", "Camera"],
    [executable, "--permissions", "settings", "Automation", "com.apple.finder"],
  ]);

  answer = { code: 1, stdout: "", stderr: "Harness: responsibility_spawnattrs_setdisclaim is not in this system\n" };
  const failed = await runner.check();
  assert.equal(failed?.length, 17);
  assert.ok(failed?.every((permission) => permission.state === "unknown" && permission.reason === "Harness Launcher --permissions failed: Harness: responsibility_spawnattrs_setdisclaim is not in this system"));
  await assert.rejects(runner.request("ask", "Camera", undefined), /Harness Launcher --permissions failed: Harness: responsibility/);

  answer = { code: 0, stdout: "not json\n", stderr: "" };
  assert.equal((await runner.check())?.[0]?.reason, "Harness Launcher --permissions failed: not a permission: not json");

  answer = { code: 0, stdout: '{"system":{"macos":"27.2.1","trusted":true,"trustedEveryApp":true}}\n{"service":"AppManagement","state":"unknown","reason":"its TCC database is not there"}\n', stderr: "" };
  assert.deepEqual(await runner.check(), [{ service: "AppManagement", state: "unknown", reason: "macOS 27 keeps it out of any app's reach: check it in System Settings" }]);
});

test("Harness's answers read by the running macOS: app management and the apps asked out of reach from 27, Accessibility one grant for every app or the chosen ones from 27.3, its pane named", () => {
  const outOfReach = "macOS 27 keeps it out of any app's reach: check it in System Settings";
  const read: PermissionState[] = [
    { service: "AppManagement", state: "unknown", reason: "its TCC database is not there" },
    { service: "Accessibility", state: "granted" },
    { service: "PostEvent", state: "granted" },
    { service: "Camera", state: "denied" },
    { service: "Automation", target: "com.apple.systemevents", name: "System Events", state: "unknown", reason: "its TCC database is not there" },
    { service: "Automation", target: "com.apple.finder", name: "Finder", state: "granted" },
    { service: "Automation", state: "unknown", reason: "its TCC database does not open" },
  ];
  const system = (macos: string, trusted: boolean, trustedEveryApp: boolean) => ({ macos, trusted, trustedEveryApp });
  const one = (permissions: PermissionState[], service: string, target?: string) => permissions.find((permission) => permission.service === service && permission.target === target);

  // 26: as Harness read them
  assert.deepEqual(decidePermissions(system("26.4", true, true), read), read);
  const notGranted26 = decidePermissions(system("26.4.1", false, false), [{ service: "Accessibility", state: "not-granted" }]);
  assert.deepEqual(notGranted26, [{ service: "Accessibility", state: "not-granted", reason: "switch it on in System Settings: Accessibility" }]);

  // 27.0–27.2: out of reach; the switches as read; the pane's name of these versions
  for (const macos of ["27.0.0", "27.2.1"]) {
    const decided = decidePermissions(system(macos, true, true), read);
    assert.deepEqual(one(decided, "AppManagement"), { service: "AppManagement", state: "unknown", reason: outOfReach });
    assert.deepEqual(one(decided, "Accessibility"), { service: "Accessibility", state: "granted" });
    assert.deepEqual(one(decided, "PostEvent"), { service: "PostEvent", state: "granted" });
    assert.deepEqual(one(decided, "Camera"), { service: "Camera", state: "denied" });
    assert.deepEqual(one(decided, "Automation", "com.apple.systemevents"), { service: "Automation", target: "com.apple.systemevents", name: "System Events", state: "unknown", reason: outOfReach });
    assert.deepEqual(one(decided, "Automation", "com.apple.finder"), { service: "Automation", target: "com.apple.finder", name: "Finder", state: "granted" });
    assert.deepEqual(one(decided, "Automation"), { service: "Automation", state: "unknown", reason: "its TCC database does not open" });
  }
  const unreadable27 = decidePermissions(system("27.2.1", false, false), [{ service: "Accessibility", state: "unknown", reason: "its TCC database does not open" }]);
  assert.deepEqual(unreadable27, [{ service: "Accessibility", state: "unknown", reason: "its TCC database does not open; switch it on in System Settings: Device Control and Data Access" }]);

  // 27.3 and later: Accessibility and posting events from the two answers, whatever was read
  const pane273 = "add Harness with + in System Settings: System & App Protection Override";
  for (const macos of ["27.3.0", "28.0"]) {
    const none = decidePermissions(system(macos, false, false), read);
    assert.deepEqual(one(none, "Accessibility"), { service: "Accessibility", state: "not-granted", reason: pane273 });
    assert.deepEqual(one(none, "PostEvent"), { service: "PostEvent", state: "not-granted" });
    assert.deepEqual(one(none, "AppManagement"), { service: "AppManagement", state: "unknown", reason: outOfReach });

    const every = decidePermissions(system(macos, true, true), read);
    assert.deepEqual(one(every, "Accessibility"), { service: "Accessibility", state: "granted" });
    assert.deepEqual(one(every, "PostEvent"), { service: "PostEvent", state: "granted" });

    const chosen = decidePermissions(system(macos, true, false), read);
    assert.deepEqual(one(chosen, "Accessibility"), { service: "Accessibility", state: "granted", reason: "chosen apps only" });
    assert.deepEqual(one(chosen, "PostEvent"), { service: "PostEvent", state: "not-granted", reason: "chosen apps only: macOS drops the agents' input" });
  }
});

test("this machine's: none, a stand's file on any system, Harness.app's on macOS alone", async () => {
  const file = join(scratch(), "permissions.jsonl");
  assert.equal(platformPermissions({ HARNESS_PERMISSIONS: "none" }, "darwin"), undefined);
  assert.equal(platformPermissions({ HOME: "/home/alice" }, "linux"), undefined);
  assert.notEqual(platformPermissions({ HOME: "/Users/alice" }, "darwin"), undefined);

  const stand = platformPermissions({ HARNESS_PERMISSIONS: file }, "linux");
  assert.equal(await stand?.check(), undefined, "no file: none");
  writeFileSync(file, '{"service":"FullDiskAccess","state":"denied"}\n');
  assert.deepEqual(await stand?.check(), [{ service: "FullDiskAccess", state: "denied" }]);
  assert.deepEqual(await standPermissions(file).check(), [{ service: "FullDiskAccess", state: "denied" }]);
});

/** A machine whose permissions change as they are asked for: what the runner was told, in order. */
function fakeMachine(initial: PermissionState[]): PermissionsRunner & { asked: string[]; states: PermissionState[] } {
  const machine = {
    asked: [] as string[],
    states: initial,
    async check() {
      return machine.states;
    },
    async request(way: "ask" | "settings", service: string, target: string | undefined) {
      machine.asked.push([way, service, ...(target !== undefined ? [target] : [])].join(" "));
      machine.states = machine.states.map((permission) => (permission.service === service && way === "ask" ? { ...permission, state: "granted" as const } : permission));
    },
  };
  return machine;
}

test("permissions_request through the hub: the question or the pane by the state, checked again, every client told", async () => {
  const machine = fakeMachine([
    { service: "Automation", target: "com.apple.finder", name: "Finder", state: "denied" },
    { service: "Camera", state: "not-asked" },
    { service: "FullDiskAccess", state: "not-granted" },
  ]);
  const hub = new Hub({
    name: "test",
    dataDir: join(scratch(), "home"),
    harnessVersion: "test",
    updates: { env: { HARNESS_UPDATE_CHECK: "off" } },
    keepAwake: { hold: () => ({ pid: undefined, stop: () => undefined, onExit: () => undefined }), available: async () => ({ ok: true }) },
    permissions: machine,
  });
  try {
    const operator = await watched(HubConnection.open(inProcessTransport(hub), { client: "operator" }), "the operator's connection");
    const other = await watched(HubConnection.open(inProcessTransport(hub), { client: "other" }), "the other connection");
    let told: HubStatus | undefined;
    other.onEvent((event) => {
      if (event.ev === "hub") {
        told = event.status;
      } else {
        // another event
      }
    });

    // checked at the start, in the order shown
    await until(() => hub.status().permissions !== undefined, "the permissions checked at the hub's start");
    assert.deepEqual(
      hub.status().permissions?.map((permission) => permission.service),
      ["FullDiskAccess", "Camera", "Automation"],
    );

    await operator.request("permissions_request", { service: "FullDiskAccess" });
    const camera = await operator.request("permissions_request", { service: "Camera" });
    await operator.request("permissions_request", { service: "Automation", target: "com.apple.finder" });
    assert.deepEqual(machine.asked, ["settings FullDiskAccess", "ask Camera", "settings Automation com.apple.finder"]);
    assert.equal(camera.permissions?.find((permission) => permission.service === "Camera")?.state, "granted", "checked again after the dialog closed");
    await until(() => told?.permissions?.find((permission) => permission.service === "Camera")?.state === "granted", "the other client told");

    // what changed in System Settings shows at the next check
    machine.states = machine.states.map((permission) => (permission.service === "FullDiskAccess" ? { ...permission, state: "granted" as const } : permission));
    const checked = await operator.request("permissions_check", {});
    assert.equal(checked.permissions?.[0]?.state, "granted");

    const invalid = (error: unknown): boolean => error instanceof RequestError && error.code === "invalid_record";
    await assert.rejects(operator.request("permissions_request", { service: "Teleport" }), invalid);
    await assert.rejects(operator.request("permissions_request", { service: "Camera", target: "com.apple.finder" }), invalid);
    operator.close();
    other.close();
  } finally {
    await hub.close();
  }
});
