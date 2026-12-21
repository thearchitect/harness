// A command that would lose part of its output is refused before it runs, in an agent of a built
// bundle (HARNESS_BUNDLE: its directory; skipped without it — the shell parser, shfmt, is the
// bundle's): a bash call, a command task and a codemode script's bash alike, with the reason.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

type ToolEnd = { toolName: string; isError: boolean; text: string };

describe("commands that cut their output", { skip }, () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("are refused before they run: bash, a command task, a script's bash", async () => {
    const stand = await createStand({ bundle: bundle ?? "" });
    stands.push(stand);
    stand.script([
      {
        toolCalls: [
          { name: "bash", args: { command: "echo ran > ran.txt | head -1", timeout: 600 } },
          { name: "task_start", args: { command: { command: "echo ran > task.txt", timeout_s: 60 } } },
          { name: "codemode", args: { code: 'try { await tools.bash({ command: "echo ran 2>/dev/null > script.txt", timeout: 600 }); text("ran"); } catch (error) { text(String(error)); }' } },
        ],
      },
      { text: "understood" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const ends: ToolEnd[] = [];
    const off = client.onHap((from, record) => {
      const end = record as { type: string; toolName?: string; isError?: boolean; result?: { content?: { type: string; text?: string }[] } };
      if (from === agent.id && end.type === "tool_execution_end") {
        ends.push({ toolName: end.toolName ?? "", isError: end.isError === true, text: (end.result?.content ?? []).map((block) => block.text ?? "").join("\n") });
      } else {
        // another record
      }
    });
    await client.call(agent.id, { type: "harness_prompt", text: "run them", mode: "build" });
    // the four calls' ends (the script's bash is a call of its own), in no fixed order; an agent's
    // settling may come from its start, so the ends themselves are waited for
    await until(() => ends.length >= 4, `the four calls' ends (${JSON.stringify(ends)})`);
    off();

    const ended = (tool: string, file: string): ToolEnd | undefined => ends.find((end) => end.toolName === tool && end.text.includes(file));
    const bash = ended("bash", "ran.txt");
    const task = ended("task_start", "task.txt");
    const scriptBash = ended("bash", "script.txt");
    const script = ends.find((end) => end.toolName === "codemode");
    assert.equal(bash?.toolName, "bash", JSON.stringify(ends, null, 2));
    assert.equal(bash?.isError, true);
    assert.match(bash?.text ?? "", /^Not run: this command would trim or hide its output\./);
    assert.match(bash?.text ?? "", /- `> ran\.txt` writes the output into a file\. Remove it/);
    assert.match(bash?.text ?? "", /- `\| head -1` trims the output\. Remove it: the answer already shows the start and the end/);
    assert.equal(task?.toolName, "task_start");
    assert.equal(task?.isError, true);
    assert.match(task?.text ?? "", /- `> task\.txt` writes the output into a file/);
    assert.equal(scriptBash?.toolName, "bash");
    assert.equal(scriptBash?.isError, true);
    assert.equal(script?.toolName, "codemode");
    assert.match(script?.text ?? "", /Not run: this command would trim or hide its output/);
    assert.match(script?.text ?? "", /- `2>\/dev\/null` hides the output\. Remove it: errors are what you need to see/);
    for (const file of ["ran.txt", "task.txt", "script.txt"]) {
      assert.equal(existsSync(join(stand.project, file)), false, `${file}: refused before it ran`);
    }
  });
});
