// A command runs as written and is recorded whole, in an agent of a built bundle (HARNESS_BUNDLE:
// its directory; skipped without it — the shell parser and tee are the bundle's): a bash call that
// filters and hides its output and goes on after a failure answers with the failed verdict and the
// last lines its filter let through, numbered, and the session's store of output holds everything,
// what was filtered too; a command task's end tells the same output, and output_get gives it again;
// a codemode script's bash gets what the command showed, exactly as printed. A redirect into a file
// is in the store on the file's channel, and the file keeps its bytes; output that is not text is the
// mark of where it went and how many bytes it was, in the store, the answer and a script's stdout
// alike.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { commandOutputPath, CommandOutputReader, type OutputChannel, type StoredLine } from "#store/command-output.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

type ToolEnd = { toolName: string; isError: boolean; text: string };

/** A line of an answer: `<number> <stamp> <channel> <text>`, in its YAML's block or, alone, inline after `text: `. */
const NUMBERED = (channel: string, text: string): RegExp => new RegExp(`^(?: *|text: )\\d+ \\+\\d{2}:\\d{2}:\\d{2}\\.\\d{3} ${channel} ${text}$`, "m");

/**
 * A command task that runs `command`, then ends only once `go` exists: its end, held until the run
 * that started it is over, wakes a run of its own (an end within the run joins that run).
 */
const heldUntil = (go: string, command: string): string => `${command}; while [ ! -e ${go} ]; do sleep 0.05; done`;

/** The agent's tool calls' ends as they come, and how many of its runs have settled. */
function watch(client: HubConnection, agent: string): { ends: ToolEnd[]; settled: () => number; off: () => void } {
  const ends: ToolEnd[] = [];
  let settled = 0;
  const off = client.onHap((from, record) => {
    const end = record as { type: string; toolName?: string; isError?: boolean; result?: { content?: { type: string; text?: string }[] } };
    if (from !== agent) {
      // another agent's record
    } else if (end.type === "tool_execution_end") {
      ends.push({ toolName: end.toolName ?? "", isError: end.isError === true, text: (end.result?.content ?? []).map((block) => block.text ?? "").join("\n") });
    } else if (end.type === "agent_settled") {
      settled += 1;
    } else {
      // another record
    }
  });
  return { ends, settled: () => settled, off };
}

/** A command's lines on `channels` as the session's store keeps them, read as any reader does. */
function stored(stand: Stand, sessionId: string, ref: { bash: number } | { task: string }, channels: readonly OutputChannel[]): StoredLine[] {
  const reader = CommandOutputReader.openReadOnly(commandOutputPath(stand.layout.commandOutput, sessionId));
  try {
    const row = reader?.find(ref);
    return row !== undefined && reader !== undefined ? reader.readLines(row.key, { channels }) : [];
  } finally {
    reader?.close();
  }
}

describe("commands are recorded whole", { skip }, () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("bash, a command task, output_get and a script's bash: the verdict over every command, the last lines shown, the whole output kept", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    const go = join(stand.root, "head-go");
    stand.script([
      {
        toolCalls: [
          { name: "bash", args: { command: 'seq 1 30 | grep "^2"; ls /nonexistent-x 2>/dev/null; echo "exit $?"', timeout_seconds: 600 } },
          { name: "codemode", args: { code: 'const r = await tools.bash({ command: "printf \'{\\\\\\"a\\\\\\": 1}\\\\n\' | cat", timeout_seconds: 600 }); text(r.stdout);' } },
          { name: "task_start", args: { command: { command: heldUntil(go, "seq 1 5 | head -2"), name: "head", timeout_seconds: 60, expected_seconds: 30 } } },
        ],
      },
      { text: "read" },
      // the task's end starts a run: it reads the task's output there
      { toolCalls: [{ name: "output_get", args: { id: "t1" } }], on: "event" },
      { text: "done" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const { ends, settled, off } = watch(client, agent.id);
    await client.call(agent.id, { type: "harness_prompt", text: "run them", mode: "build" });
    await until(() => settled() > 0, "the run that started the task over");
    writeFileSync(go, "");
    await until(() => ends.some((end) => end.toolName === "output_get"), "the calls' ends and output_get's");
    off();

    // bash: failed by ls, though echo came after it; the filter's lines shown; the store has all 30
    const bash = ends.find((end) => end.toolName === "bash" && end.text.includes("failed_command: ls"));
    assert.ok(bash !== undefined, JSON.stringify(ends, null, 2));
    assert.equal(bash.isError, true);
    assert.match(bash.text, /^id: b1\nstate: failed\nexit_code: \d\nfailed_command: ls \/nonexistent-x 2>\/dev\/null\n/);
    assert.match(bash.text, /\n {2}shown: 12\n/);
    assert.match(bash.text, NUMBERED("shown", "29"));
    assert.match(bash.text, NUMBERED("shown", "exit \\d"));
    const full = stored(stand, agent.sessionId, { bash: 1 }, ["stdout", "stderr"]).map((line) => line.text);
    assert.ok(full.includes("1"), "what the filter took is kept");
    assert.ok(full.some((line) => /ls: .*nonexistent-x/.test(line)), "what went to /dev/null too");

    // a script's bash: what the command showed, exactly
    const script = ends.find((end) => end.toolName === "codemode");
    assert.match(script?.text ?? "", /\nOutput:\n\n\{"a": 1\}\n$/, "the stream as printed: no number, nothing added");

    // the task's end and output_get: one output
    const output = ends.find((end) => end.toolName === "output_get");
    assert.match(output?.text ?? "", /^id: t1\nstate: done\nexit_code: 0\n/);
    assert.match(output?.text ?? "", NUMBERED("stdout", "2"));
  });

  test("a redirect into a file and binary output: the file's text on its channel with its path, the file's bytes its own, binary only as its mark", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    const go = join(stand.root, "redirect-go");
    stand.script([
      {
        toolCalls: [
          { name: "bash", args: { command: "seq 1 3 > out.txt; printf 'a\\0b' > bin; echo after", timeout_seconds: 600 } },
          { name: "codemode", args: { code: "const r = await tools.bash({ command: \"printf 'ok\\\\n'; printf '\\\\0\\\\001\\\\n'; echo after\", timeout_seconds: 600 }); text(r.stdout);" } },
          { name: "task_start", args: { command: { command: heldUntil(go, "echo hidden > hidden.log 2>&1; echo shown"), name: "redirect", timeout_seconds: 60, expected_seconds: 30 } } },
        ],
      },
      { text: "read" },
      { toolCalls: [{ name: "output_get", args: { id: "t1" } }], on: "event" },
      { text: "done" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const { ends, settled, off } = watch(client, agent.id);
    await client.call(agent.id, { type: "harness_prompt", text: "run them", mode: "build" });
    await until(() => settled() > 0, "the run that started the task over");
    writeFileSync(go, "");
    await until(() => ends.some((end) => end.toolName === "output_get"), "the calls' ends and output_get's");
    off();

    // bash: the files' text on their channel with their paths; the binary file's bytes its own, its text a mark
    const bash = ends.find((end) => end.toolName === "bash");
    assert.equal(bash?.isError, false, JSON.stringify(ends, null, 2));
    const files = stored(stand, agent.sessionId, { bash: 1 }, ["file"]);
    assert.deepEqual(files.filter((line) => line.path?.endsWith("/out.txt")).map((line) => line.text), ["1", "2", "3"]);
    const binary = files.filter((line) => line.path?.endsWith("/bin")).map((line) => line.text);
    // the text before the NUL kept, the rest of its line (NUL and b) the mark
    assert.equal(binary.length, 2, files.map((line) => line.text).join("\n"));
    assert.equal(binary[0], "a");
    assert.match(binary[1] ?? "", /^\[binary → .+\/bin: 2 bytes\]$/);
    // the answer: what the command showed; its files' lines counted, kept in the store
    assert.match(bash?.text ?? "", /\n {2}file: 5\n/);
    assert.match(bash?.text ?? "", NUMBERED("shown", "after"));
    assert.deepEqual(readFileSync(`${stand.project}/bin`), Buffer.from("a\0b"));

    // a script's bash: the text, the run's one mark, the text after it
    const script = ends.find((end) => end.toolName === "codemode");
    assert.match(script?.text ?? "", /\nOutput:\n\nok\n\[binary → stdout: 3 bytes\]\nafter\n$/);

    // the task, read with output_get (stdout, stderr and files by default): what it hid in a file on
    // the file's channel with its path, what it printed on stdout
    const output = ends.find((end) => end.toolName === "output_get");
    assert.match(output?.text ?? "", NUMBERED("file:.+/hidden\\.log", "hidden"));
    assert.match(output?.text ?? "", NUMBERED("stdout", "shown"));
    const hidden = stored(stand, agent.sessionId, { task: "t1" }, ["file"]);
    assert.deepEqual(hidden.map((line) => [line.path?.replace(/^.*\//, ""), line.text]), [["hidden.log", "hidden"]]);
    assert.equal(readFileSync(`${stand.project}/hidden.log`, "utf8"), "hidden\n");
  });
});
