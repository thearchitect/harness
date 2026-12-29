// The hub as a macOS service (hub-service.ts): the LaunchAgent's job and plist (its arguments, its
// keys), the profile's harness taken and a store's refused, install/remove/status as launchctl is
// asked and answers; `service run` waiting while a window holds the hub's socket, then running the
// hub through the login shell, its code and its signal passed through.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { socketPath } from "#hub/endpoints/unix.ts";
import { until } from "#testkit/wait.ts";
import { installService, removeService, SERVICE_LABEL, serviceJob, servicePlist, servicePlistPath, serviceRun, serviceStatus, stableHarness, statusLines, type ServicePlace } from "./hub-service.ts";

/** A bundle in a store of its own, and a profile's link to its harness. */
function bundle(root: string): { store: string; harness: string; profile: string } {
  const store = join(root, "store");
  const harness = join(store, "abc-harness", "bin", "harness");
  mkdirSync(join(store, "abc-harness", "bin"), { recursive: true });
  writeFileSync(harness, "#!/bin/sh\n");
  chmodSync(harness, 0o755);
  const profile = join(root, "profile", "bin", "harness");
  mkdirSync(join(root, "profile", "bin"), { recursive: true });
  symlinkSync(harness, profile);
  return { store, harness, profile };
}

type Ran = { command: string; args: string[] };

function place(root: string, executable: string, answers: Record<string, number> = {}, printed = ""): { place: ServicePlace; ran: Ran[] } {
  const ran: Ran[] = [];
  return {
    ran,
    place: {
      platform: "darwin",
      home: join(root, "home"),
      harnessHome: join(root, "h"),
      harnessHomeSet: true,
      uid: 501,
      executable,
      run: async (command, args) => {
        ran.push({ command, args });
        const code = answers[args[0] ?? ""] ?? 0;
        return { code, stdout: args[0] === "print" ? printed : "", stderr: code !== 0 ? "launchctl said no" : "" };
      },
    },
  };
}

test("the job: Harness --launch the profile's harness hub service run [--config], HARNESS_HOME kept when set, its log; the plist's keys", (t) => {
  const root = mkdtempSync(join(tmpdir(), "harness-service-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { profile } = bundle(root);
  const { place: at } = place(root, profile);
  const harness = join(root, "home", "Applications", "Harness.app", "Contents", "MacOS", "Harness");

  const job = serviceJob(at, "hub & co.json");
  assert.deepEqual(job.programArguments, [harness, "--launch", profile, "hub", "service", "run", "--config", join(process.cwd(), "hub & co.json")]);
  assert.deepEqual(job.environment, { HARNESS_HOME: join(root, "h") });
  assert.equal(job.log, join(layoutOf(join(root, "h")).log, "hub-service.log"));
  assert.equal(job.label, SERVICE_LABEL);
  assert.deepEqual(serviceJob({ ...at, harnessHomeSet: false }).programArguments, [harness, "--launch", profile, "hub", "service", "run"]);
  assert.equal(serviceJob({ ...at, harnessHomeSet: false }).environment, undefined);

  const plist = servicePlist(job);
  assert.match(plist, /<key>Label<\/key>\n {2}<string>io\.github\.thearchitect\.harness\.hub<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\n {2}<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\n {2}<dict>\n {4}<key>SuccessfulExit<\/key>\n {4}<false\/>\n {2}<\/dict>/);
  assert.match(plist, /<key>ThrottleInterval<\/key>\n {2}<integer>2<\/integer>/);
  assert.ok(plist.includes("hub &amp; co.json"), "escaped");
  if (process.platform === "darwin") {
    const path = join(root, "job.plist");
    writeFileSync(path, plist);
    const read = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" })) as Record<string, unknown>;
    assert.deepEqual(read, {
      Label: SERVICE_LABEL,
      ProgramArguments: job.programArguments,
      EnvironmentVariables: { HARNESS_HOME: join(root, "h") },
      RunAtLoad: true,
      KeepAlive: { SuccessfulExit: false },
      ThrottleInterval: 2,
      StandardOutPath: job.log,
      StandardErrorPath: job.log,
    });
  } else {
    // launchd's plutil is macOS's: the text above is the check
  }
});

test("the harness it runs: the profile's link as it is; a store's path, a link inside the store, none or a missing one refused", (t) => {
  const root = mkdtempSync(join(tmpdir(), "harness-service-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { store, harness, profile } = bundle(root);
  assert.equal(stableHarness(profile), profile);
  assert.throws(() => stableHarness(harness), /run it through your profile's harness .*the service must reach the next update/);
  const inside = join(store, "def-profile", "bin", "harness");
  mkdirSync(join(store, "def-profile", "bin"), { recursive: true });
  symlinkSync(harness, inside);
  assert.throws(() => stableHarness(inside), /not .*def-profile/);
  assert.throws(() => stableHarness(undefined), /not a bundle's/);
  assert.throws(() => stableHarness(join(root, "nothing")), /is not there/);
});

test("install: refused without a placed Harness.app; the plist written, booted out then bootstrapped; remove and status as launchctl answers", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "harness-service-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { profile } = bundle(root);
  const { place: at, ran } = place(root, profile, { bootout: 3 });
  await assert.rejects(installService(at), /Harness\.app is not placed/);
  assert.deepEqual(ran, []);

  const macos = join(root, "home", "Applications", "Harness.app", "Contents", "MacOS");
  mkdirSync(macos, { recursive: true });
  writeFileSync(join(macos, "Harness"), "");
  const plist = await installService(at);
  assert.equal(plist, servicePlistPath(join(root, "home")));
  assert.equal(readFileSync(plist, "utf8"), servicePlist(serviceJob(at)));
  assert.ok(existsSync(layoutOf(join(root, "h")).log), "the log's directory made");
  assert.deepEqual(ran, [
    { command: "/bin/launchctl", args: ["bootout", `gui/501/${SERVICE_LABEL}`] },
    { command: "/bin/launchctl", args: ["bootstrap", "gui/501", plist] },
  ]);
  await assert.rejects(installService(place(root, profile, { bootstrap: 5 }).place), /launchctl bootstrap: launchctl said no/);

  const printed = `gui/501/${SERVICE_LABEL} = {\n\tactive count = 1\n\tstate = running\n\tprogram = Harness\n\tpid = 4242\n}\n`;
  const running = place(root, profile, {}, printed).place;
  const status = await serviceStatus(running);
  assert.deepEqual(status, { installed: true, loaded: true, state: "running", pid: 4242, answers: false });
  assert.deepEqual(statusLines(running, status), [`installed: ${plist}`, "launchd: running, pid 4242", "hub: not answering", `log: ${join(layoutOf(join(root, "h")).log, "hub-service.log")}`]);

  assert.deepEqual(await removeService(running), { unloaded: true, removed: true });
  assert.ok(!existsSync(plist));
  const gone = place(root, profile, { bootout: 3, print: 113 }).place;
  assert.deepEqual(await removeService(gone), { unloaded: false, removed: false });
  assert.deepEqual(await serviceStatus(gone), { installed: false, loaded: false, answers: false });
  assert.equal(statusLines(gone, { installed: false, loaded: false, answers: false })[1], "launchd: not loaded");
});

/** A harness that tells what it was run with, then exits 75 (`restart hub`) or waits for its signal. */
function fakeHarness(root: string, then: "exit 75" | "exec tail -f /dev/null"): { path: string; told: string } {
  const path = join(root, "fake harness");
  const told = join(root, "told");
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@" > '${told}.part'\nmv '${told}.part' '${told}'\n${then}\n`);
  chmodSync(path, 0o755);
  return { path, told };
}

test("service run: waits while a window holds the hub's socket, then the hub through the login shell; its code passed through", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "hs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const harnessHome = join(root, "h");
  const { run, hubLock } = layoutOf(harnessHome);
  mkdirSync(run, { recursive: true });
  // a window holding the hub: its lock (this process, alive) and its socket listening
  writeFileSync(hubLock, `${process.pid}\n`);
  const window = createServer((socket) => socket.end());
  await new Promise<void>((done) => window.listen(socketPath(harnessHome), done));
  const fake = fakeHarness(root, "exit 75");
  let told = "";
  const ended = serviceRun({ harnessHome, executable: fake.path, shell: "/bin/sh", config: "hub.json", signals: new EventEmitter(), stderr: { write: (text: string) => (told += text) } });

  await until(() => told.includes("waiting for it to close"), "the service waiting for the window's hub");
  assert.ok(!existsSync(fake.told), "the hub not started while the window holds it");
  rmSync(hubLock);
  await new Promise<void>((done) => window.close(() => done()));

  assert.equal(await ended, 75);
  assert.deepEqual(readFileSync(fake.told, "utf8").trim().split("\n"), ["hub", "--config", join(process.cwd(), "hub.json")]);
});

test("service run: with nothing holding the hub it starts at once; a TERM passed on, its end 128+15", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "hs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = fakeHarness(root, "exec tail -f /dev/null");
  const signals = new EventEmitter();
  let told = "";
  const ended = serviceRun({ harnessHome: join(root, "h"), executable: fake.path, shell: "/bin/sh", signals, stderr: { write: (text: string) => (told += text) } });
  await until(() => existsSync(fake.told), "the hub started");
  assert.equal(told, "", "no wait told");
  assert.deepEqual(readFileSync(fake.told, "utf8").trim().split("\n"), ["hub"]);
  signals.emit("SIGTERM");
  assert.equal(await ended, 128 + 15);
});
