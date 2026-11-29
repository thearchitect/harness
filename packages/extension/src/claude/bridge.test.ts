// The bridge to Claude Code over its socket: a request without the token is refused; tools/list
// gives the tools as they are now; tools/call carries the tool use id from its `_meta`; a change of
// the tools reaches the relay as list_changed; notifications get no answer.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LineDecoder } from "#protocol/framing.ts";
import { Bridge, type McpTool } from "./bridge.ts";

test("the bridge answers MCP for harness's tools", async () => {
  let tools: McpTool[] = [{ name: "bash", description: "run", inputSchema: { type: "object" } }];
  const calls: { name: string; args: unknown; id: string | undefined }[] = [];
  const bridge = await Bridge.open(mkdtempSync(join(tmpdir(), "bridge-")), {
    tools: () => tools,
    callTool: async (name, args, id) => {
      calls.push({ name, args, id });
      return { content: [{ type: "text", text: "ok" }], isError: false };
    },
  });
  const socket = createConnection(bridge.socket);
  const decoder = new LineDecoder();
  const received: Record<string, unknown>[] = [];
  const waiters: (() => void)[] = [];
  socket.on("data", (chunk: Buffer) => {
    for (const line of decoder.push(chunk)) {
      received.push(JSON.parse(line) as Record<string, unknown>);
      waiters.shift()?.();
    }
  });
  const next = (): Promise<Record<string, unknown>> => new Promise((resolve) => waiters.push(() => resolve(received.at(-1) ?? {})));
  const send = (token: string, message: object): void => void socket.write(`${JSON.stringify({ token, kind: "mcp", message })}\n`);
  try {
    let reply = next();
    send("wrong", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.deepEqual(await reply, { error: "unauthorized" });

    reply = next();
    send(bridge.token, { jsonrpc: "2.0", method: "notifications/initialized" });
    send(bridge.token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.deepEqual(((await reply).result as { tools: McpTool[] }).tools.map((tool) => tool.name), ["bash"], "the notification got no answer");

    reply = next();
    send(bridge.token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "bash", arguments: { command: "ls" }, _meta: { "claudecode/toolUseId": "toolu_7" } } });
    assert.deepEqual((await reply).result, { content: [{ type: "text", text: "ok" }], isError: false });
    assert.deepEqual(calls, [{ name: "bash", args: { command: "ls" }, id: "toolu_7" }]);

    reply = next();
    tools = [...tools, { name: "read", description: "read", inputSchema: { type: "object" } }];
    bridge.toolsChanged();
    assert.deepEqual(await reply, { jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  } finally {
    socket.destroy();
    bridge.close();
  }
});
