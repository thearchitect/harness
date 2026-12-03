// bash runs in the session's shell (shell.ts): a pipeline fails when any of its commands fails, so
// a failure behind a filter never passes for success.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Interrupts } from "../core/interrupts.ts";
import { registerBuiltins } from "./builtins.ts";

const dir = mkdtempSync(join(tmpdir(), "builtins-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Tool = { name: string; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<unknown> };

/** bash as registered: the extension API as far as the builtins use it, a context of one session. */
function bash(): (command: string) => Promise<unknown> {
  const tools = new Map<string, Tool>();
  const pi = { registerTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as ExtensionAPI;
  registerBuiltins(pi, new Interrupts(), dir);
  const ctx = { cwd: dir, sessionManager: { getSessionId: () => "session-1", getSessionFile: () => undefined } } as unknown as ExtensionContext;
  const tool = tools.get("bash");
  if (tool === undefined) {
    throw new Error("bash is not registered");
  } else {
    return (command) => tool.execute("call-1", { command }, undefined, undefined, ctx);
  }
}

test("bash: a pipeline fails when any of its commands fails", async () => {
  const run = bash();
  const failed = (await run("false | cat")) as { isError?: boolean; structuredContent: { exit_code: number } };
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent.exit_code, 1);

  const passed = (await run("echo ok | cat")) as { isError?: boolean; structuredContent: { output: string; exit_code: number } };
  assert.equal(passed.isError, undefined);
  assert.equal(passed.structuredContent.output, "ok\n");
});
