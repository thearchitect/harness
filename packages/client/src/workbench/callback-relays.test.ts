import assert from "node:assert/strict";
import { test } from "node:test";
import type { CallbackResponse } from "#protocol/callback.ts";
import { CallbackRelays, type CallbackRelaysHost } from "./callback-relays.ts";

const link = (port: number, path = "/callback"): string => `https://auth.example/authorize?client_id=c&redirect_uri=${encodeURIComponent(`http://127.0.0.1:${port}${path}`)}&state=s`;

function relays(options: { listens?: boolean; connected?: Set<string> } = {}): { relays: CallbackRelays; requests: { hub: string; target: string }[]; notices: string[] } {
  const requests: { hub: string; target: string }[] = [];
  const notices: string[] = [];
  const connected = options.connected ?? new Set(["home", "far"]);
  const host: CallbackRelaysHost = {
    listens: options.listens ?? true,
    home: () => "home",
    connected: (hub) => connected.has(hub),
    request: async (hub, args): Promise<CallbackResponse> => {
      requests.push({ hub, target: args.target });
      return { status: 200, headers: { "content-type": "text/html" }, body: "" };
    },
    notify: (message) => notices.push(message),
    changed: () => undefined,
    log: () => undefined,
  };
  return { relays: new CallbackRelays(host), requests, notices };
}

test("a link to another machine's hub with a loopback way back is passed on; one of this machine's hub, or without a way back, is not", () => {
  const { relays: open } = relays();
  open.linkOpened(link(4001), "home");
  open.linkOpened("https://example.com/page", "far");
  open.linkOpened(link(4002), undefined);
  assert.deepEqual(open.list(), []);
  open.linkOpened(link(4003), "far");
  assert.deepEqual(
    open.list().map(({ hub, host, port, path }) => ({ hub, host, port, path })),
    [{ hub: "far", host: "127.0.0.1", port: 4003, path: "/callback" }],
  );
});

test("a window that cannot listen passes nothing on", () => {
  const { relays: open } = relays({ listens: false });
  open.linkOpened(link(4003), "far");
  assert.deepEqual(open.list(), []);
});

test("the answer on the redirect path ends the way back; another request (a favicon) passes on without ending it", async () => {
  const { relays: open, requests } = relays();
  open.linkOpened(link(4003), "far");
  const key = open.list()[0]?.key ?? "";
  await open.relay(key, "/favicon.ico");
  assert.equal(open.list().length, 1);
  await open.relay(key, "/callback?code=x&state=s");
  assert.deepEqual(open.list(), []);
  assert.deepEqual(requests, [
    { hub: "far", target: "/favicon.ico" },
    { hub: "far", target: "/callback?code=x&state=s" },
  ]);
  await assert.rejects(open.relay(key, "/callback"), /way back is over/);
});

test("a newer link on the port replaces the way back; a busy port drops it with a notice; a hub gone hides it", () => {
  const connected = new Set(["home", "far", "other"]);
  const { relays: open, notices } = relays({ connected });
  open.linkOpened(link(4003), "far");
  const first = open.list()[0]?.key;
  open.linkOpened(link(4003, "/other"), "other");
  assert.deepEqual(
    open.list().map(({ hub, path }) => ({ hub, path })),
    [{ hub: "other", path: "/other" }],
  );
  assert.notEqual(open.list()[0]?.key, first);
  connected.delete("other");
  assert.deepEqual(open.list(), []);
  connected.add("other");
  open.busy(open.list()[0]?.key ?? "");
  assert.deepEqual(open.list(), []);
  assert.deepEqual(notices, ["port 4003 is busy on this machine: paste the address the browser ends on"]);
});
