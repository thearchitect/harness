// A tool's answer over the limits (tools/answer-limit.ts) reaches the model as its start, its end
// and the file it is kept in whole, in the session workspace. A short answer is the model's as it
// is. The long one here is task_start's of a command of 2500 lines (its answer names the command):
// a tool that does not cut its own answers, as the task list that once flooded a session. codemode
// is not it: it cuts its own output to its budget (pi's codemode `maxOutputTokens`). The command
// stays under Linux's limit of one argument (128 KB: `bash -c` takes it whole), so the answer is over
// the lines' limit; the bytes' is the unit test's (tools/answer-limit.test.ts).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";

const stands: Stand[] = [];
after(async () => {
  for (const stand of stands) {
    await stand.down();
  }
});

/** The tool results of a request, as the model got them. */
function toolResults(request: unknown): string[] {
  const messages = (request as { context?: { messages?: { role: string; content?: unknown }[] } }).context?.messages ?? [];
  return messages.filter((message) => message.role === "toolResult").map((message) => JSON.stringify(message.content));
}

test("an answer over 2000 lines: the model gets its start, its end and the file it is whole in; a short one as it is", async () => {
  const stand = await createStand({});
  stands.push(stand);
  // held: its end would start a run of its own
  const command = ["sleep 600", ...Array.from({ length: 2500 }, (_, index) => `# line ${index} x`)].join("\n");
  stand.script([
    { toolCalls: [{ name: "task_start", args: { command: { command, name: "long", timeout_seconds: null, expected_seconds: null } } }] },
    { toolCalls: [{ name: "task_list", args: {} }] },
    { text: "done" },
  ]);
  const client = await stand.connect();
  const { agent } = await client.request("agent_start", { cwd: stand.project });
  await client.request("agent_attach", { agent: agent.id, level: "full" });
  const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
  await client.call(agent.id, { type: "harness_prompt", text: "go", mode: "build" });
  await end;

  const [first, second] = toolResults(stand.requests().at(-1));
  assert.ok(first !== undefined && second !== undefined, "both answers reached the model");
  const file = /the whole is (\S+\.txt)/.exec(JSON.parse(first)[0].text as string)?.[1] ?? "";
  assert.match(file, /\/tool-results\/[^/]+\.txt$/, `kept in the session workspace; the model got: ${first.slice(0, 600)}`);
  assert.ok(existsSync(file));
  const whole = readFileSync(file, "utf8");
  assert.ok(whole.includes("line 0 ") && whole.includes("line 2499 "), "the file holds the answer whole");
  const shown = JSON.parse(first)[0].text as string;
  assert.ok(shown.length < 16 * 1024, `the model's part is small: ${shown.length}`);
  assert.ok(shown.includes("line 0 ") && shown.includes("line 2499 ") && !shown.includes("line 1250 "), "its start and its end");
  assert.match(second, /long/);
  assert.doesNotMatch(second, /the whole is/);
});
