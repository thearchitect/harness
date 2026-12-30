// `harness diagram` with streams of its own: the formats, -o, what goes to a terminal, the exit codes
// and the command line's errors.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { diagramCommand, exitCodeOf, type DiagramIo } from "./diagram.ts";

const FLOW = "flowchart TD\n  A[Client] -->|ws| B{Hub}\n  B --> C[Agent]";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const dir = mkdtempSync(join(tmpdir(), "harness-diagram-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Run = { code: number; stdout: (string | Uint8Array)[]; stderr: string };

async function run(argv: string[], options: { stdin?: string; stdinTTY?: boolean; stdoutTTY?: boolean; columns?: number } = {}): Promise<Run> {
  const stdout: (string | Uint8Array)[] = [];
  let stderr = "";
  const io: DiagramIo = {
    stdin: { isTTY: options.stdinTTY ?? false, read: async () => options.stdin ?? "" },
    stdout: { isTTY: options.stdoutTTY ?? false, ...(options.columns !== undefined ? { columns: options.columns } : {}), write: (data) => void stdout.push(data) },
    stderr: { write: (text) => void (stderr += text) },
  };
  const code = await diagramCommand(argv, io);
  return { code, stdout, stderr };
}

test("text on stdout by default, from stdin", async () => {
  const result = await run([], { stdin: FLOW });
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.match(String(result.stdout.join("")), /│ Client │[\s\S]*│ Agent │/);
});

test("a file, as svg and png into -o", async () => {
  const input = join(dir, "flow.mmd");
  writeFileSync(input, FLOW);
  const svgFile = join(dir, "flow.svg");
  const pngFile = join(dir, "flow.png");
  assert.equal((await run([input, "--format", "svg", "-o", svgFile])).code, 0);
  assert.match(readFileSync(svgFile, "utf8"), /^<svg/);
  assert.doesNotMatch(readFileSync(svgFile, "utf8"), /var\(/);
  assert.equal((await run([input, "--format", "png", "--theme", "dark", "--scale", "1", "-o", pngFile])).code, 0);
  assert.deepEqual([...readFileSync(pngFile).subarray(0, 8)], PNG_SIGNATURE);
});

test("png to a pipe, never to a terminal without -o", async () => {
  const piped = await run(["-", "--format", "png"], { stdin: FLOW });
  assert.equal(piped.code, 0);
  assert.deepEqual([...(piped.stdout[0] as Uint8Array).subarray(0, 8)], PNG_SIGNATURE);
  await assert.rejects(run(["-", "--format", "png"], { stdin: FLOW, stdoutTTY: true }), /-o <file>/);
});

test("a syntax error: exit 1, mermaid's code frame on stderr", async () => {
  const result = await run([], { stdin: "flowchart TD\n  A[Unclosed" });
  assert.equal(result.code, 1);
  assert.deepEqual(result.stdout, []);
  assert.match(result.stderr, /line 2/);
  assert.match(result.stderr, /2 \|   A\[Unclosed/);
});

test("text wider than --width, or than the terminal: exit 1, how wide it needs", async () => {
  const wide = "flowchart LR\n  A[A very long label one] --> B[Another very long label two] --> C[And a third very long label]";
  const given = await run(["--width", "10"], { stdin: wide });
  assert.equal(given.code, 1);
  assert.match(given.stderr, /^needs \d+ columns, 10 available\n$/);
  const terminal = await run([], { stdin: wide, stdoutTTY: true, columns: 12 });
  assert.match(terminal.stderr, /12 available/);
});

test("the exit code of a failure: 2 for a format the type cannot draw, 1 for the rest", () => {
  assert.equal(exitCodeOf({ failure: "x", reason: "format" }), 2);
  for (const reason of ["syntax", "type", "limit", "width", "internal"] as const) {
    assert.equal(exitCodeOf({ failure: "x", reason }), 1, reason);
  }
});

test("the command line's errors", async () => {
  await assert.rejects(run(["--format", "pdf"], { stdin: FLOW }), /--format pdf: one of text, svg, png/);
  await assert.rejects(run(["--theme", "dark"], { stdin: FLOW }), /--theme and --scale are for/);
  await assert.rejects(run(["--format", "png", "--width", "40"], { stdin: FLOW }), /--width and --charset are for/);
  await assert.rejects(run(["--format", "svg", "--scale", "2"], { stdin: FLOW }), /--scale is for/);
  await assert.rejects(run(["--width", "0"], { stdin: FLOW }), /a whole number above 0/);
  await assert.rejects(run(["a", "b"], { stdin: FLOW }), /one diagram at a time/);
  await assert.rejects(run([], { stdinTTY: true }), /pipe the diagram in/);
});
