// A stand's machine's browser outlives its hub (its holder is a session of its own): a test file's
// process that ends with its stands not taken down ends their browsers too. Stopped by a signal, it
// ends their holders itself; killed at once, the next process to make a stand ends them, and removes
// each home once nothing of it runs.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { after, test } from "node:test";
import { holderPlace, readPid } from "#extension/browser/holder-place.ts";
import { createStandHome, type StandHome } from "./stand.ts";
import { sweepOrphans } from "./orphans.ts";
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
