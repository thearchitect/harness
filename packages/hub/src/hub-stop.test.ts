// The hub's end is bounded: a step that does not end in its time (a browser host that ignores the
// end of its channel and SIGTERM) is told, its process killed, and the end goes on to the last step.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { readLogs } from "#hub/log-files.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { Hub } from "./hub.ts";

/** Whether a process is alive. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("an agent still starting when the hub stops is stopped with it, its start refused; nobody new connects", async () => {
  const root = mkdtempSync(join(tmpdir(), "hub-stop-"));
  mkdirSync(join(root, "project"));
  const pidFile = join(root, "agent.pid");
  // an agent that never says hello: its start is underway when the hub stops
  const agent = join(root, "silent-agent.mjs");
  writeFileSync(agent, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => undefined, 1000);\n`);
  const hub = new Hub({ name: "test", dataDir: join(root, "home"), harnessVersion: "test", agentCommand: [process.execPath, agent], stopStepMs: 300 });
  const connection = await HubConnection.open(inProcessTransport(hub), { client: "test" });

  // its outcome kept as it comes: the hub's end closes the connection under it
  const start = connection.request("agent_start", { cwd: join(root, "project") }).then(
    () => "started",
    (error: unknown) => error,
  );
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "", "the agent launched");
  const pid = Number(readFileSync(pidFile, "utf8"));

  await hub.close();
  await until(() => !alive(pid), "the starting agent ended with the hub");
  assert.ok((await watched(start, "the start's outcome")) instanceof Error, "its start is refused");
  await assert.rejects(watched(HubConnection.open(inProcessTransport(hub), { client: "test" }), "a connection to the stopped hub"), /is stopping/, "a stopping hub takes no one new");
});

test("a step of the hub's end that does not end in time is told, what it holds killed, and the end goes on", async () => {
  const root = mkdtempSync(join(tmpdir(), "hub-stop-"));
  const pidFile = join(root, "host.pid");
  // a browser host that never answers and outlives the end of its channel and SIGTERM
  const host = join(root, "stubborn-host.mjs");
  writeFileSync(host, `import { writeFileSync } from "node:fs";\nprocess.on("SIGTERM", () => undefined);\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => undefined, 1000);\n`);
  const hub = new Hub({ name: "test", dataDir: join(root, "home"), harnessVersion: "test", browserHostCommand: [process.execPath, host], stopStepMs: 300 });
  const connection = await HubConnection.open(inProcessTransport(hub), { client: "test" });

  // the host started by a request it never answers
  void connection.request("browser_open", {}).catch(() => undefined);
  await until(() => {
    try {
      return readFileSync(pidFile, "utf8") !== "";
    } catch {
      return false;
    }
  }, "the host started");
  const pid = Number(readFileSync(pidFile, "utf8"));

  await hub.close();
  await until(() => !alive(pid), "the host killed");
  const events = readLogs(join(root, "home", "log"), { sources: ["hub"] }).map((record) => [record.event, record.step]);
  assert.deepEqual(
    events.filter(([event]) => event === "hub_stop" || event === "hub_stop_late"),
    [
      ["hub_stop", undefined],
      ["hub_stop_late", "browsers"],
    ],
  );
});
