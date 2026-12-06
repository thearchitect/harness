// An agent's exit is told after its last record: an agent that writes and exits at once has every
// record delivered before its exit, however its process's exit and its stream's end are ordered;
// what it wrote to stderr last is in its log.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgentLink, type AgentRecord } from "./agent-link.ts";

const dir = mkdtempSync(join(tmpdir(), "agent-link-"));

/** An agent that writes `count` records on its stream, a line on stderr, and exits at once. */
const agent = join(dir, "agent.mjs");
writeFileSync(
  agent,
  [
    'import { Socket } from "node:net";',
    "const stream = new Socket({ fd: 3, readable: true, writable: true });",
    "const count = Number(process.env.RECORDS);",
    "for (let i = 1; i <= count; i += 1) stream.write(JSON.stringify({ type: 'n', i }) + '\\n');",
    "process.stderr.write('last words\\n');",
    "stream.end(() => process.exit(0));",
  ].join("\n"),
);

function run(index: number, count: number): { link: AgentLink; exited: Promise<{ records: AgentRecord[]; code: number | null; log: string }> } {
  const logPath = join(dir, `agent-${index}.stderr`);
  const link = new AgentLink({ command: [process.execPath, agent], cwd: dir, env: { ...process.env, RECORDS: String(count) }, logPath });
  const records: AgentRecord[] = [];
  link.onRecord((record) => records.push(record));
  return { link, exited: new Promise((resolve) => link.onExit((code) => resolve({ records, code, log: logPath }))) };
}

test("every record comes before the exit, run after run", async () => {
  for (let index = 0; index < 50; index += 1) {
    const { records, code } = await run(index, 200).exited;
    assert.equal(code, 0);
    assert.deepEqual(
      records.map((record) => record.i),
      Array.from({ length: 200 }, (_, i) => i + 1),
      `run ${index}: all records, in order, before the exit`,
    );
  }
});

test("the agent's last stderr line is in its log", async () => {
  const { link, exited } = run(100, 1);
  const { log } = await exited;
  await link.logWritten;
  assert.match(readFileSync(log, "utf8"), /last words/);
});
