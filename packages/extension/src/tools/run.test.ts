// A command of the session runs in its own process group and keeps its output whole: each stream
// in its own log, both in the order they came in the combined one, the sizes counted as they grow;
// a stop ends the whole group; a descendant left holding the pipes does not hold the end.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gone, until } from "#testkit/wait.ts";
import { CommandOutput, runToEnd, type Handed, type RunEnd, type RunOptions } from "./run.ts";
import { shellLaunch } from "./shell.ts";

/** A run with no handover ends: handed over, the test is wrong. */
function ended(end: RunEnd | Handed): RunEnd {
  if (end.how === "handed") {
    throw new Error("handed over, with no handover asked");
  } else {
    return end;
  }
}

const dir = mkdtempSync(join(tmpdir(), "run-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
function run(command: string, options: Partial<RunOptions> = {}): { output: CommandOutput; end: Promise<RunEnd> } {
  const output = new CommandOutput(join(dir, `run-${++n}`));
  return { output, end: runToEnd({ command, cwd: dir, shell: shellLaunch(dir, dir), env: process.env, output, ...options }).then(ended) };
}

test("each stream goes to its own log, and both to the combined one in the order they came", async () => {
  // the command goes on only once its last piece was received: the order is the one it wrote in. Its
  // gate is one pipe, opened once on each side and held to the end: a line on it for each piece it
  // waits after, once that piece came. (A pipe opened again for each line races: a reader that opens
  // while the last writer has not closed yet gets its end, not a line, and the next writer waits for
  // a reader for good.) Opened and written off the loop: a command that ended without reading leaves
  // an open that holds the file's end, which the watchdog tells.
  const go = join(dir, "go");
  execFileSync("mkfifo", [go]);
  let gate: Promise<FileHandle> | undefined;
  let received = "";
  const waitsAfter = ["one\n", "two\n"];
  const { output, end } = run(`echo one; exec 3< ${go}; read _ <&3; echo two >&2; read _ <&3; echo three`, {
    onData: (text) => {
      received += text;
      const next = waitsAfter[0];
      if (next !== undefined && received.includes(next)) {
        waitsAfter.shift();
        gate ??= open(go, "w");
        void gate.then((handle) => handle.write("\n"));
      } else {
        // a piece the command does not wait after
      }
    },
  });
  const ended = await end;
  await (await gate)?.close();
  assert.equal(ended.exitCode, 0);
  assert.equal(readFileSync(output.logs.stdout, "utf8"), "one\nthree\n");
  assert.equal(readFileSync(output.logs.stderr, "utf8"), "two\n");
  assert.equal(readFileSync(output.logs.combined, "utf8"), "one\ntwo\nthree\n");
  assert.deepEqual(output.sizes(), { stdout: { bytes: 10, lines: 2 }, stderr: { bytes: 4, lines: 1 }, combined: { bytes: 14, lines: 3 } });
  assert.equal(output.fitting(), "one\ntwo\nthree\n");
});

test("a last line without its newline counts; an output over the answer's size does not fit", async () => {
  const unended = run("printf 'a\\nb'");
  await unended.end;
  assert.deepEqual(unended.output.sizes().combined, { bytes: 3, lines: 2 });

  const large = run("printf '%*s' 12289 x");
  await large.end;
  assert.equal(large.output.sizes().combined.bytes, 12289);
  assert.equal(large.output.fitting(), undefined);
  assert.match(large.output.shown(), /^ {2556}…\n… [\d.]+ KB of a long line not shown — the whole output: /, "its excerpt instead");

  // many lines: the excerpt's start and end come from the output itself, the gap counts the rest
  const many = run("seq 1 5000");
  await many.end;
  const shown = many.output.shown().split("\n");
  assert.deepEqual(shown.slice(0, 20), Array.from({ length: 20 }, (_, index) => String(index + 1)));
  assert.deepEqual(shown.slice(-80), Array.from({ length: 80 }, (_, index) => String(4921 + index)));
  assert.match(shown[20] ?? "", /^… 4900 lines \([\d.]+ KB\) not shown — the whole output: .*combined\.log …$/);
});

test("an abort stops the whole process group, children included", async () => {
  const controller = new AbortController();
  let child = 0;
  const { end } = run("sleep 30 & echo $!; wait", {
    signal: controller.signal,
    onData: (text) => {
      child = Number(text.trim());
      controller.abort();
    },
  });
  const ended = await end;
  assert.equal(ended.how, "aborted");
  assert.ok(child > 1);
  await until(() => gone(child), `the group's child ${child} gone`);
});

test("a descendant left in the background holding the pipes does not hold the end", async () => {
  const { output, end } = run("sleep 30 & echo $!");
  const ended = await end;
  assert.equal(ended.how, "exit");
  assert.equal(ended.exitCode, 0);
  const child = Number(readFileSync(output.logs.stdout, "utf8").trim());
  assert.ok(child > 1);
  process.kill(child, "SIGKILL");
  await until(() => gone(child), `the background child ${child} gone`);
});
