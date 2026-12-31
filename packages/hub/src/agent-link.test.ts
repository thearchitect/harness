// An agent's exit is told after its last record: an agent that writes and exits at once has every
// record delivered before its exit, however its process's exit and its stream's end are ordered;
// what it wrote to stderr last is in its log at its exit (it writes the file itself); an end it was
// not asked for is told as a crash with its reason, a stop is not.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgentLink, type AgentExit, type AgentRecord } from "./agent-link.ts";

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
    "if (process.env.CRASH !== undefined) { process.stderr.write(process.env.CRASH + '\\n    at a frame of its stack\\n'); process.exit(1); }",
    "if (process.env.HOLD !== undefined) { stream.on('data', () => undefined); stream.on('end', () => process.exit(0)); } else { stream.end(() => process.exit(0)); }",
  ].join("\n"),
);

function run(index: number, count: number, env: Record<string, string> = {}): { link: AgentLink; exited: Promise<{ records: AgentRecord[]; exit: AgentExit; code: number | null; log: string }> } {
  const logPath = join(dir, `agent-${index}.stderr`);
  const link = new AgentLink({ command: [process.execPath, agent], cwd: dir, env: { ...process.env, RECORDS: String(count), ...env }, logPath });
  const records: AgentRecord[] = [];
  link.onRecord((record) => records.push(record));
  return { link, exited: new Promise((resolve) => link.onExit((exit) => resolve({ records, exit, code: exit.code, log: logPath }))) };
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

test("the agent's last stderr line is in its log at its exit; an exit with 0 is no crash", async () => {
  const { log, exit } = await run(100, 1).exited;
  assert.match(readFileSync(log, "utf8"), /last words/);
  assert.equal(exit.crashed, undefined);
});

test("an end nobody asked for is a crash, told by the agent's own last line", async () => {
  const { exit } = await run(101, 1, { CRASH: "[harness-agent] uncaught: Error: boom" }).exited;
  assert.equal(exit.code, 1);
  assert.equal(exit.crashed, "uncaught: Error: boom");
});

test("V8's last words are an out of memory", async () => {
  const { exit } = await run(102, 1, { CRASH: "FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory" }).exited;
  assert.equal(exit.crashed, "out of memory");
});

test("an agent the hub stops has not crashed", async () => {
  const { link, exited } = run(103, 1, { HOLD: "1" });
  await link.stop();
  const { exit } = await exited;
  assert.equal(exit.code, 0);
  assert.equal(exit.crashed, undefined);
});
