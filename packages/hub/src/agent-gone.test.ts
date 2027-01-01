// A request the hub holds for an agent (an attach waiting for its snapshot) is the hub's to answer:
// when the agent exits first, the hub answers it `agent_gone` before it tells `agent_exited`.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HubConnection, RequestError } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { Hub } from "./hub.ts";

test("an attach held when its agent exits is answered agent_gone, before the exit is told", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-agent-gone-"));
  const project = join(root, "project");
  mkdirSync(project);
  const pidFile = join(root, "agent.pid");
  // an agent that says hello and then answers nothing: its snapshot never comes
  const agent = join(root, "mute-agent.mjs");
  const hello = { type: "harness_hello", session: { sessionId: "s-mute", cwd: project, activity: "idle", usage: { costUsd: 0 } } };
  writeFileSync(
    agent,
    `import { writeFileSync, writeSync } from "node:fs";\nwriteSync(3, ${JSON.stringify(`${JSON.stringify(hello)}\n`)});\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => undefined, 1000);\n`,
  );
  const hub = new Hub({ name: "test", dataDir: join(root, "home"), harnessVersion: "test", agentCommand: [process.execPath, agent] });
  const transport = inProcessTransport(hub);
  // what the hub sends, in its order: refusals by their code, the agents' exits
  const told: string[] = [];
  transport.onFrame((frame) => {
    if (frame.k === "res" && !frame.ok) {
      told.push(`refused ${frame.error.code}`);
    } else if (frame.k === "evt" && frame.event.ev === "agent_exited") {
      told.push("agent_exited");
    } else {
      // nothing this test looks at
    }
  });
  const connection = await HubConnection.open(transport, { client: "test" });
  try {
    const { agent: started } = await watched(connection.request("agent_start", { cwd: project }), "the mute agent's start");
    // its outcome kept as it comes
    const attach = connection.request("agent_attach", { agent: started.id, level: "full" }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "", "the agent launched");
    process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");

    const error = await watched(attach, "the held attach's answer");
    assert.ok(error instanceof RequestError, `the attach is refused: ${String(error)}`);
    assert.equal(error.code, "agent_gone");
    await until(() => told.includes("agent_exited"), "the exit told");
    assert.deepEqual(told, ["refused agent_gone", "agent_exited"], "answered by the hub, before agent_exited (not by the client's own rule)");
  } finally {
    connection.close();
    await hub.close();
  }
});
