// A stand's machine's browser outlives its hub (its holder is a session of its own): a test file's
// process that ends with its stands not taken down ends their browsers too. Stopped by a signal, it
// ends their holders itself; killed at once, the next process to make a stand ends them, and removes
// each home once nothing of it runs. The apps a stand registered with macOS's LaunchServices leave
// the user's database with its home, at its teardown and at the sweep alike.

import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { holderPlace, readPid } from "#extension/browser/holder-place.ts";
import { createStandHome, type StandHome } from "./stand.ts";
import { sweepOrphans } from "./orphans.ts";
import { placeApps, registeredUnder } from "./launch-services.ts";
import { TEST_IDENTIFIERS } from "./app-identifiers.ts";
import { until, untilValue } from "../wait.ts";

/** A process with a stand whose machine's browser runs: it says the stand's data directory once its holder runs. */
const WITH_A_BROWSER = `
const { endStandsWithProcess } = await import(${JSON.stringify(new URL("./orphans.ts", import.meta.url).href)});
const { createStand } = await import(${JSON.stringify(new URL("./stand.ts", import.meta.url).href)});
endStandsWithProcess();
const { holderPlace, readPid } = await import(${JSON.stringify(new URL("../../../extension/src/browser/holder-place.ts", import.meta.url).href)});
const { until } = await import(${JSON.stringify(new URL("../wait.ts", import.meta.url).href)});
const stand = await createStand({});
const hub = await stand.connect();
await hub.request("browser_open", {});
await until(() => readPid(holderPlace(stand.dataDir).holderPid) !== undefined, "the browser's holder runs");
process.stdout.write(stand.dataDir + "\\n");
process.stdin.resume();
`;

/** A process with a stand whose apps are placed: it says the stand's root once they are. */
const WITH_APPS = `
const { createStandHome } = await import(${JSON.stringify(new URL("./stand.ts", import.meta.url).href)});
const { placeApps } = await import(${JSON.stringify(new URL("./launch-services.ts", import.meta.url).href)});
const home = createStandHome();
const placed = await placeApps(home);
if (placed.browser !== "placed") throw new Error("not placed: " + JSON.stringify(placed));
process.stdout.write(home.root + "\\n");
process.stdin.resume();
`;

/** Why the tests of LaunchServices do not run here, if they do not. */
const launchServices =
  process.platform !== "darwin"
    ? "macOS only"
    : (process.env.HARNESS_MANIFEST ?? "") === "" || (JSON.parse(readFileSync(process.env.HARNESS_MANIFEST ?? "", "utf8")) as { bin?: { browserApp?: string } }).bin?.browserApp === undefined
      ? "needs the bundle's Harness Browser.app: the development shell's HARNESS_MANIFEST"
      : false;

const children: ChildProcess[] = [];
const homes: StandHome[] = [];
after(() => {
  for (const child of children) {
    child.kill("SIGKILL");
  }
  for (const home of homes) {
    home.remove();
  }
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A process with a stand and its browser: the process, the stand's data directory, its holder's pid. */
async function withABrowser(): Promise<{ child: ChildProcess; dataDir: string; holder: number }> {
  const child = spawn(process.execPath, ["--input-type=module", "-e", WITH_A_BROWSER], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
  children.push(child);
  let said = "";
  child.stdout?.on("data", (chunk: Buffer) => (said += chunk.toString()));
  const dataDir = await untilValue(() => (said.includes("\n") ? said.trim() : undefined), "the stand's browser runs");
  const holder = readPid(holderPlace(dataDir).holderPid);
  assert.ok(holder !== undefined && alive(holder), "its holder runs");
  return { child, dataDir, holder };
}

test("a process stopped by a signal ends its stands' browsers", async () => {
  const { child, holder } = await withABrowser();
  child.kill("SIGTERM");
  await until(() => child.exitCode !== null || child.signalCode !== null, "the process ends");
  await until(() => !alive(holder), "its stand's holder ends with it");
});

test("a process killed at once: the next stand made ends its browser, then removes its home", async () => {
  const { child, dataDir, holder } = await withABrowser();
  child.kill("SIGKILL");
  await until(() => child.signalCode !== null, "the process is killed");
  assert.ok(alive(holder), "its holder outlives it");

  homes.push(createStandHome());
  await until(() => !alive(holder), "the next stand's making ends the holder");
  // its home goes at a sweep after nothing of it runs (its browser's host ends with its hub's pipe)
  await until(() => {
    sweepOrphans();
    return !existsSync(dirname(dataDir));
  }, "a later sweep removes the home");
});

test("a stand's apps leave LaunchServices with its home", { skip: launchServices }, async () => {
  const home = createStandHome();
  homes.push(home);
  assert.equal((await placeApps(home)).browser, "placed");
  assert.notDeepEqual(await registeredUnder(home.root), [], "its Harness Browser is registered");
  const plist = join(home.env.HOME ?? "", "Applications", "Harness Browser.app", "Contents", "Info.plist");
  assert.equal(execFileSync("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist], { encoding: "utf8" }).trim(), TEST_IDENTIFIERS.browser, "a stand's copy never carries the real identifier");

  home.remove();
  assert.deepEqual(await registeredUnder(home.root), [], "nothing of the stand is left registered");
});

test("a killed process's stand: its apps leave LaunchServices at the sweep that removes its home", { skip: launchServices }, async () => {
  const child = spawn(process.execPath, ["--input-type=module", "-e", WITH_APPS], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
  children.push(child);
  let said = "";
  child.stdout?.on("data", (chunk: Buffer) => (said += chunk.toString()));
  const root = await untilValue(() => (said.includes("\n") ? said.trim() : undefined), "the stand's apps are placed");
  assert.notDeepEqual(await registeredUnder(root), [], "its Harness Browser is registered");

  child.kill("SIGKILL");
  await until(() => child.signalCode !== null, "the process is killed");
  await until(() => {
    sweepOrphans();
    return !existsSync(root);
  }, "a sweep removes the home");
  assert.deepEqual(await registeredUnder(root), [], "nothing of the stand is left registered");
});
