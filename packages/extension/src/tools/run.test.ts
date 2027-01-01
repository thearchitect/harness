// A command of the session runs in its own process group, recorded (record.ts), and keeps its output
// whole in the session's store (store/command-output.ts): each line numbered, on its channel —
// stdout and stderr, what its filters and /dev/null took included; a file's text with its path; what
// a filtering command showed as `shown`; what the command shows is what it would show unrecorded,
// and so is its `$?`; output that is not text is a mark everywhere; its verdict counts every command.
// A line that has not ended is written after a quiet; the answer's view is the last lines of what the
// command showed. A stop ends the whole group; a descendant left holding the pipes does not hold the
// end.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { Logger } from "#protocol/log.ts";
import { CommandOutputWriter, type OutputChannel } from "#store/command-output.ts";
import { gone, until } from "#testkit/wait.ts";
import { ANSWER_CHARS, ANSWER_LINES } from "./output-view.ts";
import { CommandOutput, PARTIAL_LINE_MS, prepareRun, runToEnd, type Handed, type OutputOptions, type RunEnd, type RunOptions } from "./run.ts";
import type { Prepared } from "./record.ts";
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
const writer = CommandOutputWriter.open(join(dir, "store", "session.db"), { log: new Logger("agent", () => undefined), keepAfter: 0 });
after(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

const shell = shellLaunch(dir, dir);
let n = 0;

/** A command's output in the store, begun as a bash call's. */
function outputOf(prepared: Prepared, options: OutputOptions = {}): CommandOutput {
  const startedAt = (options.clock ?? { now: Date.now }).now();
  const record = { writer, ...writer.begin({ kind: "bash", toolCallId: `c${n}`, command: prepared.command, startedAt, terminal: false }) };
  return new CommandOutput(record, prepared, { ...options, startedAt });
}

/** The command run recorded (`plain`: as it is, as an unrecorded shell would run it), in a folder of its own holding `files` first. */
async function run(
  command: string,
  options: Partial<RunOptions> & { plain?: boolean; files?: Record<string, string> } = {},
): Promise<{ output: CommandOutput; end: Promise<RunEnd>; cwd: string }> {
  const cwd = join(dir, `cwd-${++n}`);
  mkdirSync(cwd, { recursive: true });
  for (const [name, content] of Object.entries(options.files ?? {})) {
    writeFileSync(join(cwd, name), content);
  }
  const prepared = options.plain === true ? { command, plain: "a test's" } : await prepareRun(command, shell);
  const output = outputOf(prepared);
  return { output, end: runToEnd({ command, cwd, shell, env: process.env, output, ...options }).then(ended), cwd: realpathSync(cwd) };
}

/** The texts of a command's lines on `channels`, in their numbers' order. */
function texts(output: CommandOutput, channels: readonly OutputChannel[]): string[] {
  return writer.readLines(output.record.key, { channels }).map((line) => line.text);
}

/** Its whole output as the old full log read: stdout, stderr and files in order, a file's text after a line naming it. */
function full(output: CommandOutput): string[] {
  let path: string | undefined;
  return writer.readLines(output.record.key, { channels: ["stdout", "stderr", "file"] }).flatMap((line) => {
    const named = line.channel === "file" && line.path !== path ? [`→ ${line.path ?? ""}`] : [];
    path = line.channel === "file" ? line.path : undefined;
    return [...named, line.text];
  });
}

/** A folder's files and their bytes (base64), by their paths in it. */
function filesIn(folder: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files[relative(folder, path)] = readFileSync(path).toString("base64");
    } else {
      // a folder: its files are listed
    }
  }
  return files;
}

const NUMBERED = /^\d+ \+\d{2}:\d{2}:\d{2}\.\d{3} \S+ /;

/** The view's lines without their number, stamp and channel. */
function viewTexts(output: CommandOutput): string[] {
  const text = output.view().text;
  return text === undefined ? [] : text.split("\n").map((line) => line.replace(NUMBERED, ""));
}

test("each stream's lines are kept on their channel, numbered in the order they came; the counts as committed", async () => {
  // the command goes on only once its last piece was received: the order is the one it wrote in. Its
  // gate is one pipe, opened once on each side and held to the end: a line on it for each piece it
  // waits after, once that piece came. Opened and written off the loop: a command that ended without
  // reading leaves an open that holds the file's end, which the watchdog tells.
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
  assert.deepEqual(texts(output, ["stdout"]), ["one", "three"]);
  assert.deepEqual(texts(output, ["stderr"]), ["two"]);
  assert.deepEqual(
    writer.readLines(output.record.key, { channels: ["stdout", "stderr"] }).map((line) => [line.number, line.channel, line.text]),
    [
      [1, "stdout", "one"],
      [2, "stderr", "two"],
      [3, "stdout", "three"],
    ],
  );
  assert.deepEqual(output.counts().lines, { stdout: 2, stderr: 1, file: 0, shown: 0 });
  assert.deepEqual(output.counts().bytes, { stdout: "one\nthree\n".length, stderr: "two\n".length, file: 0, shown: 0 });
  assert.equal(output.shownStream("stdout"), "one\nthree\n");
});

test("stdout taken by its caller alone: never kept or shown; stderr kept as always", async () => {
  const taken: Buffer[] = [];
  const shown: string[] = [];
  const { output, end } = await run("printf 'the-value'; echo 'a note' >&2", { plain: true, stdout: (chunk) => taken.push(chunk), onData: (text) => shown.push(text) });
  assert.equal((await end).exitCode, 0);
  assert.equal(Buffer.concat(taken).toString("utf8"), "the-value");
  assert.deepEqual(texts(output, ["stdout"]), []);
  assert.deepEqual(full(output), ["a note"]);
  assert.deepEqual(shown, ["a note\n"]);
  assert.equal(output.shownStream("stdout"), "");
});

/**
 * Recorded and as it is: what the command shows (its lines, in any order between its streams) and
 * its `$?` the same; its output holds `full`; the verdict as said.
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

test("recorded, a command shows what it shows as it is, with the same $?; its output holds what it filtered and hid; its verdict counts every command", async () => {
  for (const [command, ok, expected] of CASES) {
    const recorded = await run(command);
    const plain = await run(command, { plain: true });
    const [recordedEnd, plainEnd] = await Promise.all([recorded.end, plain.end]);
    assert.equal(recordedEnd.exitCode, plainEnd.exitCode, `${command}: $?`);
    assert.deepEqual(sorted(recorded.output.shownStream("stdout")), sorted(plain.output.shownStream("stdout")), `${command}: stdout shown`);
    assert.deepEqual(sorted(recorded.output.shownStream("stderr")), sorted(plain.output.shownStream("stderr")), `${command}: stderr shown`);
    const fullLines = full(recorded.output);
    for (const line of expected) {
      assert.ok(fullLines.includes(line), `${command}: ${JSON.stringify(line)} in its output (${JSON.stringify(fullLines)})`);
    }
    const verdict = recorded.output.verdict(recordedEnd.exitCode);
    assert.equal(verdict.failed === undefined, ok, `${command}: the verdict ${JSON.stringify(verdict)}`);
  }
});

/**
 * Redirects into files, recorded and as they are: what the command shows, its `$?` and every file's
 * bytes the same; its output is `full` exactly (a case's lines come on one stream and the files:
 * two streams' order is their pipes') (`→ <name>`: the file's lines start, named by their path in
 * the command's folder); the verdict as said. `files`: what the folder holds first.
 */
const FILE_CASES: [command: string, ok: boolean, full: string[], files?: Record<string, string>][] = [
  ["seq 1 3 > out.txt; cat out.txt", true, ["→ out.txt", "1", "2", "3", "1", "2", "3"]],
  ["echo a > f; echo b >> f; cat f", true, ["→ f", "a", "b", "a", "b"]],
  ["echo new >> f; cat f", true, ["→ f", "new", "old", "new"], { f: "old\n" }],
  ["echo new > f; cat f", true, ["→ f", "new", "new"], { f: "old text\n" }],
  ["echo x >| f; cat f", true, ["→ f", "x", "x"]],
  ["echo o 1> o; echo e 2> e >&2", true, ["→ o", "o", "→ e", "e"]],
  ["cat /nonexistent-x &> f; echo $?", false, ["→ f", "cat: /nonexistent-x: No such file or directory", "1"]],
  ["{ echo o; echo e >&2; } > f 2>&1; echo done", true, ["→ f", "o", "e", "done"]],
  ["echo a >& f", true, ["→ f", "a"]],
  ["cat /nonexistent-x 2> err || echo failed", false, ["→ err", "cat: /nonexistent-x: No such file or directory", "failed"]],
  ["cat /nonexistent-x 2>> err", false, ["→ err", "cat: /nonexistent-x: No such file or directory"], { err: "before\n" }],
  ["exec > f; echo one; echo three", true, ["→ f", "one", "three"]],
  ["exec 2> e; cat /nonexistent-x", false, ["→ e", "cat: /nonexistent-x: No such file or directory"]],
  ["false; echo $? > f; cat f", true, ["→ f", "1", "1"]],
  ['n=0; echo hi > "f$((n+=1))"; echo $n; cat f1', true, ["→ f1", "hi", "1", "hi"]],
  ['x="a b"; echo a > $x; echo st=$? >&2', false, ["bash: line N: $x: ambiguous redirect", "st=1"]],
  ["echo a > /nonexistent-dir/f; echo st=$? >&2", false, ["bash: line N: /nonexistent-dir/f: No such file or directory", "st=1"]],
  ["set -o noclobber; echo a > g; echo b > g; echo st=$? >&2", false, ["→ g", "a", "bash: line N: g: cannot overwrite existing file", "st=1"]],
  ["for i in 1 2; do echo $i > f$i; done; cat f2", true, ["→ f1", "1", "→ f2", "2", "2"]],
  ["g() { echo body; } > g; g; g", true, ["→ g", "body", "body"]],
  ["bash -c 'echo inner > i'; cat i", true, ["→ i", "inner", "inner"]],
  // not a file kept: a fifo (`/dev/stderr` is no case: on Linux node's pipes are sockets, which it cannot open)
  ["mkfifo p; cat p & echo a > p; wait", true, ["a"]],
  ["(echo late) > bg & wait; cat bg", true, ["→ bg", "late", "late"]],
];

/** Its output with the command's folder taken out of the files' paths, and a shell's line number. */
function fullOf(output: CommandOutput, cwd: string): string[] {
  return full(output).map((line) => line.replace(`→ ${cwd}/`, "→ ").replace(/^.*bash: line \d+: /, "bash: line N: "));
}

test("a redirect into a file is recorded: the file gets its bytes as always, the store its text with its path, the statuses and verdict as they were", async () => {
  for (const [command, ok, expected, files] of FILE_CASES) {
    const recorded = await run(command, { ...(files !== undefined ? { files } : {}) });
    const plain = await run(command, { plain: true, ...(files !== undefined ? { files } : {}) });
    const [recordedEnd, plainEnd] = await Promise.all([recorded.end, plain.end]);
    assert.equal(recordedEnd.exitCode, plainEnd.exitCode, `${command}: $?`);
    const shown = (output: CommandOutput, cwd: string): string[] => sorted(`${output.shownStream("stdout")}${output.shownStream("stderr")}`.replace(/bash: line \d+: /g, "").replaceAll(cwd, ""));
    assert.deepEqual(shown(recorded.output, recorded.cwd), shown(plain.output, plain.cwd), `${command}: what it shows`);
    assert.deepEqual(filesIn(recorded.cwd), filesIn(plain.cwd), `${command}: the files' bytes`);
    assert.deepEqual(fullOf(recorded.output, recorded.cwd), expected, `${command}: its output`);
    const verdict = recorded.output.verdict(recordedEnd.exitCode);
    assert.equal(verdict.failed === undefined, ok, `${command}: the verdict ${JSON.stringify(verdict)}`);
  }
});

test("masked: every channel, what it shows, its lines and its view hold the mask; the file it writes its bytes; its text otherwise exact", async () => {
  const value = "s3cret-value";
  const cwd = join(dir, "masked");
  mkdirSync(cwd, { recursive: true });
  const command = `echo "a ${value} b"; echo "err ${value}" >&2; echo "file ${value}" > out.txt; echo "x ${value}" | grep x; echo plain`;
  const output = outputOf(await prepareRun(command, shell), { mask: (text) => text.replaceAll(value, "***") });
  const lines: string[] = [];
  output.onLine((line) => lines.push(line.text));
  const data: string[] = [];
  ended(await runToEnd({ command, cwd, shell, env: process.env, output, onData: (text) => data.push(text) }));

  const kept = writer.readLines(output.record.key, { channels: ["stdout", "stderr", "file", "shown"] }).map((line) => line.text);
  assert.ok(!kept.join("\n").includes(value), `no value in ${kept.join("\n")}`);
  assert.deepEqual(texts(output, ["stdout"]).filter((text) => text !== "x ***"), ["a *** b", "plain"], "stdout's text, masked");
  assert.deepEqual(texts(output, ["stderr"]), ["err ***"]);
  assert.deepEqual(texts(output, ["file"]), ["file ***"], "the file's text, masked");
  assert.equal(readFileSync(join(cwd, "out.txt"), "utf8"), `file ${value}\n`, "the file it writes gets its bytes");
  assert.ok(!lines.join("\n").includes(value), "its listeners");
  assert.ok(!data.join("").includes(value), "its live output");
  assert.ok(!`${output.shownStream("stdout")}${output.shownStream("stderr")}`.includes(value), "what it showed, for scripts");
  assert.ok(!JSON.stringify(output.view()).includes(value), "the answer's view");
});

test("a mask that throws: the call fails with the reason, the command's group stopped, nothing unmasked kept", async () => {
  // its end comes only by the stop: it sleeps far longer than a test waits
  const command = "echo fine; echo boom; sleep 600";
  const cwd = join(dir, "broken-mask");
  mkdirSync(cwd, { recursive: true });
  const output = outputOf(await prepareRun(command, shell), {
    mask: (text) => {
      if (text.includes("boom")) {
        throw new Error("the mask broke");
      } else {
        return text;
      }
    },
  });
  await assert.rejects(runToEnd({ command, cwd, shell, env: process.env, output }), /^Error: the command's output could not be handled: the mask broke$/);
  assert.ok(!full(output).join("\n").includes("boom"), "nothing of what the mask could not take");
});

test("a redirect into the store's own directory is not followed: the store never feeds itself", async () => {
  const command = `echo once >> ${join(dir, "store", "notes.txt")}; echo after`;
  const output = outputOf(await prepareRun(command, shell));
  ended(await runToEnd({ command, cwd: dir, shell, env: process.env, output }));
  assert.deepEqual(full(output), ["after"]);
});

test("binary output is never kept: stdout, stderr and a file's text get one mark of where its run went and how many bytes; the text after it is kept", async () => {
  const out = await run("printf 'text\\n'; printf '\\0\\001\\n'; echo after");
  await out.end;
  const mark = "[binary → stdout: 3 bytes]";
  assert.deepEqual(texts(out.output, ["stdout"]), ["text", mark, "after"]);
  assert.equal(out.output.shownStream("stdout"), `text\n${mark}\nafter\n`);
  assert.deepEqual(viewTexts(out.output), ["text", mark, "after"]);

  const err = await run("printf '\\377' >&2");
  await err.end;
  assert.deepEqual(texts(err.output, ["stderr"]), ["[binary → stderr: 1 bytes]"]);
  assert.equal(err.output.shownStream("stderr"), "[binary → stderr: 1 bytes]\n");

  const file = await run("printf 'a\\nb\\0c\\nafter\\n' > bin; wc -c < bin");
  await file.end;
  assert.deepEqual(readFileSync(join(file.cwd, "bin")), Buffer.from("a\nb\0c\nafter\n"), "the file keeps its bytes");
  const fileMark = `[binary → ${join(file.cwd, "bin")}: 3 bytes]`;
  assert.deepEqual(texts(file.output, ["file"]), ["a", "b", fileMark, "after"]);
});

test("a binary run midway is one mark at its close, the text before and after it kept; a character left incomplete at the end of a short line is binary", async () => {
  const clock = new ManualClock(0);
  const output = outputOf({ command: "m", plain: "a test's" }, { clock });
  assert.equal(output.write("stdout", Buffer.from("line\nab")), "line\nab");
  assert.equal(output.write("stdout", Buffer.from("\0cd")), "", "the run waits for its line's end");
  assert.equal(output.write("stdout", Buffer.from("\nmore text\n")), "[binary → stdout: 4 bytes]\nmore text\n");
  output.write("stderr", Buffer.from([0x6f, 0x6b, 0x0a, 0x61, 0xc3]));
  await output.close();
  assert.deepEqual(texts(output, ["stdout"]), ["line", "ab", "[binary → stdout: 4 bytes]", "more text"]);
  assert.deepEqual(texts(output, ["stderr"]), ["ok", "a", "[binary → stderr: 1 bytes]"]);
  assert.equal(output.shownStream("stdout"), "line\nab[binary → stdout: 4 bytes]\nmore text\n");
});

test("a quiet closes a binary run: its mark written after the line it cut, the line's rest text again", async () => {
  const clock = new ManualClock(0);
  const output = outputOf({ command: "q", plain: "a test's" }, { clock });
  assert.equal(output.write("stdout", Buffer.from("50% \0\u0001")), "50% ");
  clock.advance(PARTIAL_LINE_MS);
  assert.equal(output.write("stdout", Buffer.from(" 100%\n")), " 100%\n");
  await output.close();
  assert.deepEqual(texts(output, ["stdout"]), ["50% ", "[binary → stdout: 2 bytes]", " 100%"]);
  assert.equal(output.shownStream("stdout"), "50% [binary → stdout: 2 bytes]\n 100%\n");
});

test("an assignment's failure is its substitution's: the failed command named is the one inside", async () => {
  const { output, end } = await run("f=$(ls /nonexistent-x)");
  const done = await end;
  assert.equal(output.verdict(done.exitCode).failed?.command, "ls /nonexistent-x");
});

test("a command that filters shows its view: the lines its filters let through, as `shown`; its whole output beside it", async () => {
  const { output, end } = await run("seq 1 30 | grep '^2'");
  await end;
  const filtered = ["2", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29"];
  assert.deepEqual(texts(output, ["shown"]), filtered);
  assert.equal(texts(output, ["stdout"]).length, 30);
  assert.equal(output.view().line_count, 30);
  assert.equal(output.view().line_count_by_channel.shown, 11);
  assert.deepEqual(viewTexts(output), filtered);
});

test("a line that has not ended is written after a quiet; what comes after it is a line of its own, its bytes counted without a newline", async () => {
  const clock = new ManualClock(1000);
  const output = outputOf({ command: "p", plain: "a test's" }, { clock });
  output.write("stdout", Buffer.from("50%"));
  clock.advance(PARTIAL_LINE_MS);
  output.write("stdout", Buffer.from(" 100%\nnext\n"));
  await output.close();
  assert.deepEqual(texts(output, ["stdout"]), ["50%", " 100%", "next"]);
  assert.equal(output.counts().bytes.stdout, "50% 100%\nnext\n".length);
  assert.deepEqual(writer.readLines(output.record.key, { channels: ["stdout"] }).map((line) => line.at), [2000, 2000, 2000]);
});

test("the answer's view: the last lines within their count and characters, each numbered; a line too long keeps its head and its end", async () => {
  const output = outputOf({ command: "b", plain: "a test's" }, { clock: new ManualClock(0) });
  output.write("stdout", Buffer.from(`${Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join("\n")}\n`));
  const many = output.view();
  assert.equal(many.text?.split("\n").length, ANSWER_LINES);
  assert.equal(many.text?.split("\n").at(-1), "50 +00:00:00.000 stdout line 50");
  assert.deepEqual([many.first_line, many.last_line], [31, 50]);
  output.write("stdout", Buffer.from(`${"x".repeat(ANSWER_CHARS * 2)}END\n`));
  const long = output.view().text ?? "";
  assert.equal(long.split("\n").length, 1);
  assert.ok(long.startsWith("51 +00:00:00.000 stdout ...") && long.endsWith("xEND") && long.length <= ANSWER_CHARS, long.slice(0, 40));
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
  const child = Number(texts(output, ["stdout"])[0]);
  assert.ok(child > 1);
  process.kill(child, "SIGKILL");
  await until(() => gone(child), `the background child ${child} gone`);
});
