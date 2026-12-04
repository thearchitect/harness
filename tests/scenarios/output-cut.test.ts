// Commands keep their output: a command that runs answers with its status, its streams' sizes and
// logs, and its output when it is small — the same for bash and for a task's end. (A command that
// would lose part of its output is refused: tests/smoke/output-cut.test.ts, on the bundle, whose
// shell parser the refusal needs.)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";
import type { HubConnection } from "#client/connection.ts";

type ToolEnd = { toolName: string; isError: boolean; text: string };

/** The tools' ends of one prompt's run, in order, once it settled. */
async function run(client: HubConnection, agent: string, prompt: string): Promise<ToolEnd[]> {
  const ends: ToolEnd[] = [];
  const off = client.onHap((from, record) => {
    const end = record as { type: string; toolName?: string; isError?: boolean; result?: { content?: { type: string; text?: string }[] } };
    if (from === agent && end.type === "tool_execution_end") {
      ends.push({ toolName: end.toolName ?? "", isError: end.isError === true, text: (end.result?.content ?? []).map((block) => block.text ?? "").join("\n") });
    } else {
      // another record
    }
  });
  const settled = nextRecord(client, agent, (record) => record.type === "agent_settled");
  await client.call(agent, { type: "harness_prompt", text: prompt, mode: "build" });
  await settled;
  off();
  return ends;
}

describe("commands keep their output", () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("bash and a command task answer alike: the whole output when it is small, else only the logs", async () => {
    const stand = await createStand();
    stands.push(stand);
    stand.script([
      {
        toolCalls: [
          { name: "bash", args: { command: "seq 1 3" } },
          { name: "bash", args: { command: "seq 1 101" } },
          { name: "task_start", args: { command: { command: "seq 1 3" }, wait: {} } },
          { name: "task_start", args: { command: { command: "seq 1 101" }, wait: {} } },
        ],
      },
      { text: "read" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const [smallBash, largeBash, smallTask, largeTask] = await run(client, agent.id, "count");

    const sizes3 = "stdout 3 lines, 6 B · stderr 0 lines · combined 3 lines, 6 B";
    assert.match(smallBash?.text ?? "", new RegExp(`^exit 0 · \\d+\\.\\d s\\n${sizes3}\\nlogs: (.+)/\\{stdout,stderr,combined\\}\\.log\\n\\n1\\n2\\n3\\n$`));
    assert.match(largeBash?.text ?? "", /\nover 100 lines \/ 12 KB: the output waits whole in the logs/);
    assert.doesNotMatch(largeBash?.text ?? "", /^101$/m);
    const dir = /logs: (.+)\/\{stdout,stderr,combined\}\.log/.exec(largeBash?.text ?? "")?.[1] ?? "";
    assert.equal(readFileSync(join(dir, "stdout.log"), "utf8").split("\n").length, 102, "the whole output in its log");

    assert.match(smallTask?.text ?? "", new RegExp(`t1 seq 1 3: done \\(exit 0\\) · \\d+\\.\\d s\\n\\s*${sizes3}`));
    assert.match(smallTask?.text ?? "", /\n\s+1\n\s+2\n\s+3\n/);
    assert.match(largeTask?.text ?? "", /over 100 lines \/ 12 KB: the output waits whole in the logs/);
    assert.doesNotMatch(largeTask?.text ?? "", /^\s*101$/m);
  });
});
