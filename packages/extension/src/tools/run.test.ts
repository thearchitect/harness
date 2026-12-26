// A command of the session runs in its own process group, recorded (record.ts), and keeps its output
// whole: each stream's exact bytes in its own log, everything in the order it came in the combined
// one, each line stamped; what the command shows is what it would show unrecorded, and so is its
// `$?`; what its filters and /dev/null took is in the full log; its verdict counts every command.
// A line that has not ended is written after a quiet; the answer's block is the last lines of what
// the command showed. A stop ends the whole group; a descendant left holding the pipes does not
// hold the end.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { gone, until } from "#testkit/wait.ts";
import { ANSWER_CHARS, ANSWER_LINES } from "./command-result.ts";
import { CommandOutput, PARTIAL_LINE_MS, prepareRun, runToEnd, type Handed, type RunEnd, type RunOptions } from "./run.ts";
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

const shell = shellLaunch(dir, dir);
let n = 0;

/** The command run recorded (`plain`: as it is, as an unrecorded shell would run it). */
async function run(command: string, options: Partial<RunOptions> & { plain?: boolean } = {}): Promise<{ output: CommandOutput; end: Promise<RunEnd> }> {
  const cwd = join(dir, `cwd-${++n}`);
  execFileSync("mkdir", ["-p", cwd]);
  const prepared = options.plain === true ? { command, plain: "a test's" } : await prepareRun(command, shell);
  const output = new CommandOutput(join(dir, `run-${n}`), prepared);
  return { output, end: runToEnd({ command, cwd, shell, env: process.env, output, ...options }).then(ended) };
}

const STAMP = /^\+\d{2}:\d{2}:\d{2}\.\d{3} /;

/** A log's lines without their stamps, each checked to have one. */
function unstamped(path: string): string[] {
  const text = readFileSync(path, "utf8");
  return (text === "" ? [] : text.replace(/\n$/, "").split("\n"))
    .map((line) => {
      assert.match(line, STAMP, `${path}: a stamped line`);
      return line.replace(STAMP, "");
    });
}

test("each stream's exact bytes go to its own log, every line stamped to the combined one in the order it came", async () => {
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
  const { output, end } = await run(`echo one; exec 3< ${go}; read _ <&3; echo two >&2; read _ <&3; echo three`, {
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
  const done = await end;
  await (await gate)?.close();
  assert.equal(done.exitCode, 0);
  assert.equal(readFileSync(output.logs.stdout, "utf8"), "one\nthree\n");
  assert.equal(readFileSync(output.logs.stderr, "utf8"), "two\n");
  assert.deepEqual(unstamped(output.logs.combined), ["one", "two", "three"]);
  assert.deepEqual(output.sizes().combined.lines, 3);
  assert.equal(output.shownStream("stdout"), "one\nthree\n");
});

/**
 * Recorded and as it is: what the command shows (its lines, in any order between its streams) and
 * its `$?` the same; the full log holds `full`; the verdict as said.
 */
const CASES: [command: string, ok: boolean, full: string[]][] = [
  ['seq 1 5 | grep 3; echo "exit $?"', true, ["1", "5", "3", "exit 0"]],
  ["seq 1 100000 | head -2", true, ["1", "2"]],
  ["yes | head -1", true, ["y"]],
  ["false; echo done", true, ["done"]],
  ['ls /nonexistent-x; echo "exit $?"', false, []],
  ["ls /nonexistent-x || true", false, []],
  ["ls /nonexistent-x 2>/dev/null || echo missing", false, ["missing"]],
  ["ls /nonexistent-x; exit 0", false, []],
  ["(ls /nonexistent-x; true)", false, []],
  ["if ls /nonexistent-x; then echo y; else echo n; fi", false, ["n"]],
  ["for f in a b; do ls /nonexistent-$f; done; echo end", false, ["end"]],
  ["f() { ls /nonexistent-x; true; }; f", false, []],
  ["set +o pipefail; ls /nonexistent-x | cat", false, []],
  ['echo "$(ls /nonexistent-x 2>&1)"', false, []],
  ["bash -c 'ls /nonexistent-x; true'", false, []],
  ["env A=1 bash -c 'ls /nonexistent-x | cat; true'", false, []],
  ["! ls /nonexistent-x", false, []],
  ["(exit 3); echo after", false, ["after"]],
  ["( [ -f /nonexistent-x ] ); echo after", true, ["after"]],
  ["[ -f /nonexistent-x ] && echo yes; echo next", true, ["next"]],
  ["command -v nonexistent-tool || echo none", true, ["none"]],
  ["grep zzz-nomatch /etc/hosts", true, []],
  ["printf 'a\\nb\\n' | grep -c zzz", true, ["a", "b"]],
  ["seq 1 3 >/dev/null; echo ok", true, ["1", "2", "3", "ok"]],
  ["ls /nonexistent-x &>/dev/null; echo ok", false, ["ok"]],
  ["seq 1 3 > out.txt; cat out.txt | wc -l", true, ["1", "2", "3"]],
  ["exit 3", false, []],
  ["diff <(echo a) <(echo b)", true, []],
  ["cat <<'EOF' | grep b\na\nb\nEOF", true, ["a", "b"]],
  ["x=1; while [ $x -lt 3 ]; do echo $x; x=$((x+1)); done", true, ["1", "2"]],
  ["echo a | tee t.txt | grep a; cat t.txt", true, ["a"]],
  ["{ echo out; echo err >&2; } 2>&1 | grep zz", true, ["out", "err"]],
  ["case x in x) ls /nonexistent-x;; esac; echo z", false, ["z"]],
  ['echo "it\'s" | bash -c \'cat; echo "q\'\\\'\'s"\'', true, ["it's"]],
  ['f=$(grep zzz /etc/hosts); echo "[$f]"', true, ["[]"]],
  ["echo a > a.txt; f=$(diff a.txt a.txt)", true, []],
  ["f=$(ls /nonexistent-x)", false, []],
];

const sorted = (text: string | undefined): string[] => (text ?? "").split("\n").filter((line) => line !== "").sort();

test("recorded, a command shows what it shows as it is, with the same $?; its full log holds what it filtered and hid; its verdict counts every command", async () => {
  for (const [command, ok, full] of CASES) {
    const recorded = await run(command);
    const plain = await run(command, { plain: true });
    const [recordedEnd, plainEnd] = await Promise.all([recorded.end, plain.end]);
    assert.equal(recordedEnd.exitCode, plainEnd.exitCode, `${command}: $?`);
    assert.deepEqual(sorted(recorded.output.shownStream("stdout")), sorted(plain.output.shownStream("stdout")), `${command}: stdout shown`);
    assert.deepEqual(sorted(recorded.output.shownStream("stderr")), sorted(plain.output.shownStream("stderr")), `${command}: stderr shown`);
    const fullLines = unstamped(recorded.output.logs.combined);
    for (const line of full) {
      assert.ok(fullLines.includes(line), `${command}: ${JSON.stringify(line)} in the full log (${JSON.stringify(fullLines)})`);
    }
    const verdict = recorded.output.verdict(recordedEnd.exitCode);
    assert.equal(verdict.failed === undefined, ok, `${command}: the verdict ${JSON.stringify(verdict)}`);
  }
});

test("an assignment's failure is its substitution's: the failed command named is the one inside", async () => {
  const { output, end } = await run("f=$(ls /nonexistent-x)");
  const done = await end;
  assert.equal(output.verdict(done.exitCode).failed?.command, "ls /nonexistent-x");
});

test("a command that filters shows its view: the lines its filters let through, in view.log, stamped; the full log beside it", async () => {
  const { output, end } = await run("seq 1 30 | grep '^2'");
  await end;
  assert.deepEqual(unstamped(output.logs.view), ["2", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29"]);
  assert.equal(unstamped(output.logs.combined).length, 30);
  const block = output.block("done", undefined);
  assert.deepEqual(block.view, { path: output.logs.view, lines: 11 });
  assert.deepEqual(block.log, { path: output.logs.combined, lines: 30 });
  assert.deepEqual(block.lines.map((line) => line.replace(STAMP, "")), ["2", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29"]);
});

test("a line that has not ended is written after a quiet; what comes after it is a line of its own, the stream's bytes exact", async () => {
  const clock = new ManualClock(1000);
  const output = new CommandOutput(join(dir, "partial"), { command: "p", plain: "a test's" }, { clock });
  output.write("stdout", Buffer.from("50%"));
  clock.advance(PARTIAL_LINE_MS);
  output.write("stdout", Buffer.from(" 100%\nnext\n"));
  await output.close();
  assert.equal(readFileSync(output.logs.stdout, "utf8"), "50% 100%\nnext\n");
  assert.deepEqual(readFileSync(output.logs.combined, "utf8").split("\n"), ["+00:00:01.000 50%", "+00:00:01.000  100%", "+00:00:01.000 next", ""]);
});

test("the answer's block: the last lines within their count and characters; a line too long keeps its stamp and its end", async () => {
  const output = new CommandOutput(join(dir, "block"), { command: "b", plain: "a test's" }, { clock: new ManualClock(0) });
  output.write("stdout", Buffer.from(`${Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join("\n")}\n`));
  const many = output.block("done", undefined).lines;
  assert.equal(many.length, ANSWER_LINES);
  assert.equal(many.at(-1), "+00:00:00.000 line 50");
  output.write("stdout", Buffer.from(`${"x".repeat(ANSWER_CHARS * 2)}END\n`));
  const long = output.block("done", undefined).lines;
  assert.equal(long.length, 1);
  assert.ok(long[0]!.startsWith("+00:00:00.000 …") && long[0]!.endsWith("xEND") && long[0]!.length <= ANSWER_CHARS, long[0]!.slice(0, 40));
  await output.close();
});

test("an abort stops the whole process group, children included", async () => {
  const controller = new AbortController();
  let child = 0;
  let received = "";
  const { end } = await run("sleep 30 & echo $!; wait", {
    signal: controller.signal,
    onData: (text) => {
      // the pid's whole line: output comes in pieces as the pipes give them
      received += text;
      const line = /^(\d+)\n/.exec(received);
      if (line !== null && child === 0) {
        child = Number(line[1]);
        controller.abort();
      } else {
        // not the whole line yet, or aborted already
      }
    },
  });
  const done = await end;
  assert.equal(done.how, "aborted");
  assert.ok(child > 1);
  await until(() => gone(child), `the group's child ${child} gone`);
});

test("a descendant left in the background holding the pipes does not hold the end", async () => {
  const { output, end } = await run("sleep 30 & echo $!");
  const done = await end;
  assert.equal(done.how, "exit");
  assert.equal(done.exitCode, 0);
  const child = Number(readFileSync(output.logs.stdout, "utf8").trim());
  assert.ok(child > 1);
  process.kill(child, "SIGKILL");
  await until(() => gone(child), `the background child ${child} gone`);
});
