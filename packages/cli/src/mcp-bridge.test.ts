// The MCP bridge: a lent server's messages through channels of its hub, passed through; a channel that
// ends is opened again at the next message, the client's initialize given to the new server first and
// its answer kept back; a request whose channel ended, or that no channel can carry, answered with an
// error at once. A fake hub: what it is told, and the channels' frames the test gives.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelFrame, HubConnection } from "#client/connection.ts";
import { McpBridge } from "./mcp-bridge.ts";

function fakeHub(options: { refuse?: boolean } = {}) {
  const sent: { id: string; data?: string; end?: boolean }[] = [];
  const listeners = new Set<(frame: ChannelFrame) => void>();
  let channels = 0;
  const connection = {
    closed: false,
    request: async (op: string) => {
      if (op !== "channel_open") {
        throw new Error(`unexpected ${op}`);
      } else if (options.refuse === true) {
        throw new Error("the machine laptop is not reachable: its window closed");
      } else {
        channels += 1;
        return { channel: `c${channels}` };
      }
    },
    onChannel: (listener: (frame: ChannelFrame) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onClose: () => () => undefined,
    sendChannel: (frame: { k: string; id: string; data?: string }) => sent.push(frame.k === "chan_end" ? { id: frame.id, end: true } : { id: frame.id, data: frame.data ?? "" }),
  } as unknown as HubConnection;
  const give = (frame: ChannelFrame): void => {
    for (const listener of [...listeners]) {
      listener(frame);
    }
  };
  return { hub: async () => connection, sent, give };
}

test("messages pass through; a channel that ended opens again at the next message, the client's initialize first", async () => {
  const { hub, sent, give } = fakeHub();
  const out: string[] = [];
  const bridge = new McpBridge({ machine: "laptop", server: "browser", caller: "remote/a1", hub, out: (line) => out.push(line) });
  const initialize = JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} });
  const initialized = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
  await bridge.send(initialize);
  give({ k: "chan", id: "c1", data: JSON.stringify({ jsonrpc: "2.0", id: 0, result: { ok: true } }) });
  await bridge.send(initialized);
  await bridge.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} }));
  assert.deepEqual(
    sent.map((frame) => frame.id),
    ["c1", "c1", "c1"],
  );
  assert.deepEqual(out, [JSON.stringify({ jsonrpc: "2.0", id: 0, result: { ok: true } })]);

  // the channel ends with the call in flight: it is answered with why
  give({ k: "chan_end", id: "c1", error: "the machine laptop is not reachable: its window closed" });
  assert.match(out.at(-1) ?? "", /"id":1.*not reachable: its window closed/);

  // the next call: a new channel, the client's initialize and initialized first, their answer kept back
  await bridge.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {} }));
  const again = sent.filter((frame) => frame.id === "c2").map((frame) => JSON.parse(frame.data ?? "{}") as { id?: string | number; method?: string });
  assert.deepEqual(
    again.map((message) => message.method),
    ["initialize", "notifications/initialized", "tools/call"],
  );
  const replayed = again[0]?.id;
  give({ k: "chan", id: "c2", data: JSON.stringify({ jsonrpc: "2.0", id: replayed, result: { ok: true } }) });
  give({ k: "chan", id: "c2", data: JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [] } }) });
  assert.equal(out.at(-1), JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [] } }));
  assert.ok(!out.some((line) => line.includes(String(replayed))), "the repeated initialize's answer is the bridge's own");
});

test("a request no channel can carry is answered with why at once", async () => {
  const { hub } = fakeHub({ refuse: true });
  const out: string[] = [];
  const bridge = new McpBridge({ machine: "laptop", server: "browser", caller: "remote/a1", hub, out: (line) => out.push(line) });
  await bridge.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }));
  assert.deepEqual(JSON.parse(out[0] ?? "{}"), { jsonrpc: "2.0", id: 7, error: { code: -32000, message: "the machine laptop is not reachable: its window closed" } });
});
