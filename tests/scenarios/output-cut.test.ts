// Commands keep their output: a command that runs answers with its status, its streams' sizes and
// logs, and its output: whole when it is small, else its first 20 and last 80 lines and how many
// are not shown — the same for bash and for a task's end. (A command that
// would lose part of its output is refused: tests/smoke/output-cut.test.ts, on the bundle, whose
// shell parser the refusal needs.)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";
import type { HubConnection } from "#client/connection.ts";

type ToolEnd = { toolName: string; isError: boolean; text: string };

/**
 * The ends of one prompt's `count` calls, in the order they came, once all came (an agent's settling
 * may come from its start, so the ends themselves are waited for).
 */
async function run(client: HubConnection, agent: string, prompt: string, count: number): Promise<ToolEnd[]> {
  const ends: ToolEnd[] = [];
  const off = client.onHap((from, record) => {
    const end = record as { type: string; toolName?: string; isError?: boolean; result?: { content?: { type: string; text?: string }[] } };
    if (from === agent && end.type === "tool_execution_end") {
      ends.push({ toolName: end.toolName ?? "", isError: end.isError === true, text: (end.result?.content ?? []).map((block) => block.text ?? "").join("\n") });
    } else {
      // another record
    }
  });
  await client.call(agent, { type: "harness_prompt", text: prompt, mode: "build" });
  await until(() => ends.length >= count, `${count} calls' ends (${JSON.stringify(ends)})`);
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
          { name: "bash", args: { command: "seq 1 3", timeout: 600 } },
          { name: "bash", args: { command: "seq 1 101", timeout: 600 } },
          { name: "task_start", args: { command: { command: "seq 1 3", timeout_s: 60 } } },
          { name: "task_start", args: { command: { command: "seq 1 101", timeout_s: 60 } } },
        ],
      },
      { text: "read" },
      // the tasks' ends come as events, each a run
      { text: "noted", on: "event" },
      { text: "noted", on: "event" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const [smallBash, largeBash] = await run(client, agent.id, "count", 4); // sequential calls: their ends in their order
    // a task's end as the model reads it: its event's text
    const told = (id: string): string | undefined =>
      (stand.requests() as { context: { messages: { content: string | { type: string; text?: string }[] }[] } }[])
        .flatMap((request) => request.context.messages)
        .flatMap((message) => (typeof message.content === "string" ? [message.content] : message.content.map((part) => part.text ?? "")))
        .find((text) => text.includes(`${id} seq 1 `));
    await until(() => told("t1") !== undefined && told("t2") !== undefined, "both tasks' ends told");
    const smallTask = { text: told("t1") };
    const largeTask = { text: told("t2") };

    const sizes3 = "stdout 3 lines, 6 B · stderr 0 lines · combined 3 lines, 6 B";
    assert.match(smallBash?.text ?? "", new RegExp(`^exit 0 · \\d+\\.\\d s\\n${sizes3}\\nlogs: (.+)/\\{stdout,stderr,combined\\}\\.log\\n\\n1\\n2\\n3\\n$`));
    const dir = /logs: (.+)\/\{stdout,stderr,combined\}\.log/.exec(largeBash?.text ?? "")?.[1] ?? "";
    const excerpt = (indent: string): RegExp => new RegExp(`\\n${indent}20\\n${indent}… 1 line \\(3 B\\) not shown — the whole output: .+/combined\\.log …\\n${indent}22\\n`);
    assert.match(largeBash?.text ?? "", excerpt(""), "its first 20 lines, the gap, its last 80");
    assert.match(largeBash?.text ?? "", /\n101\n?$/);
    assert.doesNotMatch(largeBash?.text ?? "", /^21$/m);
    assert.equal(readFileSync(join(dir, "stdout.log"), "utf8").split("\n").length, 102, "the whole output in its log");

    assert.match(smallTask?.text ?? "", new RegExp(`t1 seq 1 3: done \\(exit 0\\) · \\d+\\.\\d s\\n\\s*${sizes3}`));
    assert.match(smallTask?.text ?? "", /\n\s+1\n\s+2\n\s+3\n/);
    assert.match(largeTask?.text ?? "", excerpt("\\s*"), "a task's end alike");
    assert.doesNotMatch(largeTask?.text ?? "", /^\s*21$/m);
  });
});
