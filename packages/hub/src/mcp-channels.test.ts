// What machines lend, by each window's connection (mcp-channels.ts): a second window of a machine
// takes nothing from the first; a channel goes through any window of the machine that lends the
// server; a window that goes ends the calls it carried with why, before the sessions are told; the
// machine's servers leave with its last window.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HubFrame } from "#protocol/hub.ts";
import type { Connection } from "./hub.ts";
import { McpChannels, type Offers } from "./mcp-channels.ts";

type Window = Connection & { frames: HubFrame[] };

function window(id: string): Window {
  const frames: HubFrame[] = [];
  return { id, frames, send: (frame) => void frames.push(frame), close: () => undefined };
}

function channels(told: Offers[], order: string[] = []): McpChannels {
  return new McpChannels({
    env: {},
    agentDir: "/nonexistent",
    gate: () => "",
    offered: (offers) => {
      told.push(offers);
      order.push("offered");
    },
    listed: () => undefined,
    log: () => undefined,
    secrets: { get: async () => ({}), take: async (_caller, name) => name },
  });
}

const browser = { name: "browser", description: "The machine's browser" };
const desktop = { name: "desktop", description: "The machine's desktop" };

test("two windows of one machine: the second's offer takes nothing from the first; the servers leave with the last", () => {
  const told: Offers[] = [];
  const mcp = channels(told);
  const first = window("w1");
  const second = window("w2");
  mcp.offer(first, "artem@laptop", [browser, desktop]);
  mcp.offer(second, "artem@laptop", [browser]);
  assert.deepEqual(mcp.offers(), [{ machine: "artem@laptop", servers: [browser, desktop] }]);
  assert.equal(told.length, 1, "the same servers of the same machine are told once");

  mcp.disconnect(second);
  assert.deepEqual(mcp.offers(), [{ machine: "artem@laptop", servers: [browser, desktop] }], "the first still lends");
  assert.equal(told.length, 1);
  const id = mcp.open(window("agent"), "artem@laptop", "browser", "remote/a1");
  assert.deepEqual(first.frames.at(-1), { k: "chan_open", id, server: "browser", caller: "remote/a1" }, "through the window that is left");

  mcp.disconnect(first);
  assert.deepEqual(mcp.offers(), []);
  assert.deepEqual(told.at(-1), []);
  assert.throws(() => mcp.open(window("agent"), "artem@laptop", "browser", "remote/a1"), /the machine artem@laptop is not reachable: no window of it is open/);
});

test("a channel goes through a window that lends the server; another machine's windows are theirs", () => {
  const mcp = channels([]);
  const laptop = window("w1");
  const workstation = window("w2");
  mcp.offer(laptop, "artem@laptop", [browser]);
  mcp.offer(workstation, "artem@workstation", [desktop]);
  assert.throws(() => mcp.open(window("agent"), "artem@laptop", "desktop", "remote/a1"), /the machine artem@laptop lends no desktop/);
  mcp.open(window("agent"), "artem@workstation", "desktop", "remote/a1");
  assert.equal(workstation.frames.length, 1);
  assert.equal(laptop.frames.length, 0);
});

test("a window that goes ends the calls it carried, with why, before the sessions are told what is lent", () => {
  const order: string[] = [];
  const mcp = channels([], order);
  const first = window("w1");
  const second = window("w2");
  const agent = window("agent");
  const record = agent.send;
  agent.send = (frame) => {
    record(frame);
    order.push(frame.k);
  };
  mcp.offer(first, "artem@laptop", [browser]);
  order.length = 0;
  const id = mcp.open(agent, "artem@laptop", "browser", "remote/a1");
  mcp.offer(second, "artem@laptop", [browser]);

  // another window of the machine lends it: call again
  mcp.disconnect(first);
  assert.deepEqual(agent.frames.at(-1), { k: "chan_end", id, error: "the window of artem@laptop that carried this call closed: call it again" });

  // the last one: the machine is gone, the call told first
  const again = mcp.open(agent, "artem@laptop", "browser", "remote/a1");
  order.length = 0;
  mcp.disconnect(second);
  assert.deepEqual(agent.frames.at(-1), { k: "chan_end", id: again, error: "the machine artem@laptop is not reachable: its window closed" });
  assert.deepEqual(order, ["chan_end", "offered"]);
});

test("an offer of nothing withdraws the window's alone", () => {
  const mcp = channels([]);
  const first = window("w1");
  const second = window("w2");
  mcp.offer(first, "artem@laptop", [browser]);
  mcp.offer(second, "artem@laptop", [desktop]);
  mcp.offer(second, "artem@laptop", []);
  assert.deepEqual(mcp.offers(), [{ machine: "artem@laptop", servers: [browser] }]);
});

test("a server of this machine is opened only when it can be lent; none listed yet, none is", () => {
  const mcp = channels([]);
  assert.throws(() => mcp.open(window("w1"), undefined, "browser", "remote/a1"), /no MCP server browser on this machine/);
});
