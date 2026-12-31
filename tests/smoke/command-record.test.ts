// A command runs as written and is recorded whole, in an agent of a built bundle (HARNESS_BUNDLE:
// its directory; skipped without it — the shell parser and tee are the bundle's): a bash call that
// filters and hides its output and goes on after a failure answers with the failed verdict, the
// last lines its filter let through, stamped, and the whole log, which holds what was filtered; a
// command task's end tells the same block, and task_output gives it again; a codemode script's bash
// gets what the command showed, exactly as printed. A redirect into a file is in the log, after a
// line naming the file, and the file keeps its bytes; output that is not text is the mark of where
// it went and how many bytes it was, in the log, the answer and a script's stdout alike.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

type ToolEnd = { toolName: string; isError: boolean; text: string };

const STAMPED = (text: string): RegExp => new RegExp(`^\\+\\d{2}:\\d{2}:\\d{2}\\.\\d{3} ${text}$`, "m");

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

describe("commands are recorded whole", { skip }, () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("bash, a command task, task_output and a script's bash: the verdict over every command, the last lines shown, the whole log", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    const go = join(stand.root, "head-go");
    stand.script([
      {
        toolCalls: [
          { name: "bash", args: { command: 'seq 1 30 | grep "^2"; ls /nonexistent-x 2>/dev/null; echo "exit $?"', timeout: 600 } },
          { name: "codemode", args: { code: 'const r = await tools.bash({ command: "printf \'{\\\\\\"a\\\\\\": 1}\\\\n\' | cat", timeout: 600 }); text(r.stdout);' } },
          { name: "task_start", args: { command: { command: heldUntil(go, "seq 1 5 | head -2"), name: "head", timeout_s: 60, expect_s: 30 } } },
        ],
      },
      { text: "read" },
      // the task's end starts a run: it reads the task's output there
      { toolCalls: [{ name: "task_output", args: { id: "t1" } }], on: "event" },
      { text: "done" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const { ends, settled, off } = watch(client, agent.id);
    await client.call(agent.id, { type: "harness_prompt", text: "run them", mode: "build" });
    await until(() => settled() > 0, "the run that started the task over");
    writeFileSync(go, "");
    await until(() => ends.some((end) => end.toolName === "task_output"), "the calls' ends and task_output's");
    off();

    // bash: failed by ls, though echo came after it; the filter's lines shown; the whole log has all 30
    const bash = ends.find((end) => end.toolName === "bash" && end.text.includes("failed: ls"));
    assert.ok(bash !== undefined, JSON.stringify(ends, null, 2));
    assert.equal(bash.isError, true);
    assert.match(bash.text, /^failed \(exit \d\) · \d+\.\d s\nfailed: ls \/nonexistent-x 2>\/dev\/null → exit \d\nlog: (.+\/combined\.log) · \d+ lines · shown: .+\/view\.log · 12 lines\n\n/);
    assert.match(bash.text, STAMPED("29"));
    assert.match(bash.text, STAMPED("exit \\d"));
    const log = /log: (.+\/combined\.log)/.exec(bash.text)?.[1] ?? "";
    const full = readFileSync(log, "utf8");
    assert.match(full, STAMPED("1"), "what the filter took is in the whole log");
    assert.match(full, STAMPED("ls: .*nonexistent-x.*"), "what went to /dev/null too");

    // a script's bash: what the command showed, exactly
    const script = ends.find((end) => end.toolName === "codemode");
    assert.match(script?.text ?? "", /\nOutput:\n\n\{"a": 1\}\n$/, "the stream as printed: no stamp, nothing added");

    // the task's end and task_output: one block
    const output = ends.find((end) => end.toolName === "task_output");
    assert.match(output?.text ?? "", /^t1 head: done \(exit 0\) · \d+\.\d s\nlog: .+\/combined\.log · \d+ lines · shown: .+\/view\.log · 2 lines\n\n/);
    assert.match(output?.text ?? "", STAMPED("2"));
  });

  test("a redirect into a file and binary output: the file's text in the log after its name, the file's bytes its own, binary only as its mark", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    const go = join(stand.root, "redirect-go");
    stand.script([
      {
        toolCalls: [
          { name: "bash", args: { command: "seq 1 3 > out.txt; printf 'a\\0b' > bin; echo after", timeout: 600 } },
          { name: "codemode", args: { code: "const r = await tools.bash({ command: \"printf 'ok\\\\n'; printf '\\\\0\\\\001\\\\n'; echo after\", timeout: 600 }); text(r.stdout);" } },
          { name: "task_start", args: { command: { command: heldUntil(go, "echo hidden > hidden.log 2>&1; echo shown"), name: "redirect", timeout_s: 60, expect_s: 30 } } },
        ],
      },
      { text: "read" },
      { toolCalls: [{ name: "task_output", args: { id: "t1" } }], on: "event" },
      { text: "done" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const { ends, settled, off } = watch(client, agent.id);
    await client.call(agent.id, { type: "harness_prompt", text: "run them", mode: "build" });
    await until(() => settled() > 0, "the run that started the task over");
    writeFileSync(go, "");
    await until(() => ends.some((end) => end.toolName === "task_output"), "the calls' ends and task_output's");
    off();

    // bash: the files' text in the whole log after their names; the binary file's bytes its own, its text a mark
    const bash = ends.find((end) => end.toolName === "bash");
    assert.equal(bash?.isError, false, JSON.stringify(ends, null, 2));
    const log = /log: (.+\/combined\.log)/.exec(bash?.text ?? "")?.[1] ?? "";
    const full = readFileSync(log, "utf8");
    const lines = full.split("\n").map((line) => line.replace(/^\+\S+ /, ""));
    const named = lines.findIndex((line) => /^→ .+\/out\.txt$/.test(line));
    assert.deepEqual(lines.slice(named, named + 4).map((line) => line.replace(/^→ .+\//, "→ ")), ["→ out.txt", "1", "2", "3"], full);
    assert.match(full, STAMPED("\\[binary → .+/bin: 2 bytes\\]"));
    assert.match(full, STAMPED("after"));
    assert.deepEqual(readFileSync(`${stand.project}/bin`), Buffer.from("a\0b"));

    // a script's bash: the text, the run's one mark, the text after it
    const script = ends.find((end) => end.toolName === "codemode");
    assert.match(script?.text ?? "", /\nOutput:\n\nok\n\[binary → stdout: 3 bytes\]\nafter\n$/);

    // the task: what it hid in a file is in its log; what it showed is its view
    const output = ends.find((end) => end.toolName === "task_output");
    assert.match(output?.text ?? "", STAMPED("shown"));
    const taskLog = readFileSync(/log: (.+\/combined\.log)/.exec(output?.text ?? "")?.[1] ?? "", "utf8");
    assert.match(taskLog, STAMPED("→ .+/hidden\\.log"));
    assert.match(taskLog, STAMPED("hidden"));
    assert.equal(readFileSync(`${stand.project}/hidden.log`, "utf8"), "hidden\n");
  });
});
