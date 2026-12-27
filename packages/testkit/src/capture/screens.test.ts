// What a screen's snapshot compares: a value that changes from run to run reads the same whatever it
// was, and takes nothing of what stands beside it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { VirtualTerminal } from "../drivers/terminal.ts";
import { gridSnapshot, type GridSnapshot } from "./screens.ts";

async function snapshotOf(line: string): Promise<GridSnapshot> {
  const terminal = new VirtualTerminal(60, 1);
  terminal.write(line);
  await terminal.flushed();
  return gridSnapshot(terminal.cells());
}

test("a session id cut short compares the same whatever its end: `-29d` is no span of days", async () => {
  const plain = await snapshotOf("session 01a29cdb-1f7…");
  assert.equal(plain.rows[0], "session xxxxxxxx-xxx…");
  assert.deepEqual(await snapshotOf("session 01a29cdb-29d…"), plain);
});

test("a port the system gave reads the same whatever it is", async () => {
  assert.equal((await snapshotOf("listen 127.0.0.1:64822")).rows[0], "listen 127.0.0.1:00000");
  assert.deepEqual(await snapshotOf("http://127.0.0.1:35741"), await snapshotOf("http://127.0.0.1:64822"));
});

test("a span of time reads the same whatever its digits, its row's styles as wide as the screen", async () => {
  assert.deepEqual(await snapshotOf("Took 12.3s / $0.000"), await snapshotOf("Took 0.4s / $0.000"));
  assert.deepEqual(await snapshotOf("\u001b[2mTook 12.3s\u001b[0m"), await snapshotOf("\u001b[2mTook 0.4s\u001b[0m"));
});

test("a run's time cut short by a narrow column reads the same whatever its digits", async () => {
  assert.deepEqual(await snapshotOf("│ Took 0│ next"), await snapshotOf("│ Took 1│ next"));
  assert.deepEqual(await snapshotOf("\u001b[2mTook 0\u001b[0m│"), await snapshotOf("\u001b[2mTook 1\u001b[0m│"));
  assert.deepEqual(await snapshotOf("Took 12.│"), await snapshotOf("Took 0.4│"));
});
