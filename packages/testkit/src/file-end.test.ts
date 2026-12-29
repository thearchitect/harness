// A test file's end (file-end.ts): a file whose tests are over but whose process a timer holds ends
// failed, the report naming where the timer was made; one a socket and a child process hold, each
// with where it was made and the process at its other end; a file that leaves nothing behind ends as it
// would without the module, with no report. Each runs as nix/check.sh runs a test file, in a test
// runner of its own, with a bound of silence of a few ticks.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { watched } from "./watchdog.ts";

const MODULE = fileURLToPath(new URL("./file-end.ts", import.meta.url));

/** A fixture run as a test file of its own: how its runner ended and what it said. */
async function run(fixture: string): Promise<{ code: number | null; output: string }> {
  // a runner of its own: not a test file of this one's runner (NODE_TEST_CONTEXT)
  const { NODE_TEST_CONTEXT: _runner, ...env } = process.env;
  const child = spawn(process.execPath, ["--test", "--import", MODULE, fileURLToPath(new URL(`./fixtures/file-end/${fixture}`, import.meta.url))], {
    env: { ...env, HARNESS_TEST_SILENT_TICKS: "2" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const [code] = (await watched(once(child, "close"), `the runner of ${fixture} ends`)) as [number | null];
  return { code, output };
}

test("a file whose process a timer holds after its tests ends failed, the report naming where the timer was made", async () => {
  const { code, output } = await run("leaky.ts");
  assert.notEqual(code, 0, output);
  assert.match(output, /its process did not end/, output);
  assert.match(output, /a timer made at .*fixtures\/file-end\/leaky\.ts:6/, output);
});

test("a file whose process a request blocked in the system holds (a pipe's open) ends failed all the same, telling what holds it", async () => {
  const { code, output } = await run("blocked.ts");
  assert.notEqual(code, 0, output);
  assert.match(output, /its process did not end/, output);
  assert.match(output, /what holds it: .*FSReqPromise/, output);
});

test("a file whose process a socket and a child process hold ends failed, the report naming each: where it was made, its addresses, the process at its other end", async () => {
  const { code, output } = await run("held.ts");
  assert.notEqual(code, 0, output);
  assert.match(output, /its process did not end/, output);
  const child = /a child process, pid (\d+) \(.*\), made at .*fixtures\/file-end\/held\.ts:18/.exec(output)?.[1];
  assert.ok(child !== undefined, output);
  assert.match(output, /a TCP socket, fd \d+, 127\.0\.0\.1:\d+ → 127\.0\.0\.1:\d+, made at .*fixtures\/file-end\/held\.ts:20/, output);
  // the connection's other end and the pipes' are the child's: the line after the handle's (and its site's frames)
  assert.match(output, new RegExp(`a TCP socket, .*(?:\\n {6}\\S.*)*\\n {4}the other end: pid ${child} `), output);
  if (process.platform === "darwin" || spawnSync("ss", ["-V"]).error === undefined) {
    // the system tells a unix socket's peer: macOS's lsof, Linux's ss
    assert.match(output, new RegExp(`a pipe or a unix socket, .*(?:\\n {6}\\S.*)*\\n {4}the other end: pid ${child} `), output);
  } else {
    // Linux without ss (a build's sandbox): a child's stdio is unix sockets, and the report says why their peer is not known
    assert.match(output, /a pipe or a unix socket, .*(?:\n {6}\S.*)*\n {4}the other end: unknown on this system \(unix socket\)/, output);
  }
});

test("a file that leaves nothing behind ends as it would, with no report", async () => {
  const { code, output } = await run("clean.ts");
  assert.equal(code, 0, output);
  assert.doesNotMatch(output, /\[watchdog\]/, output);
});
