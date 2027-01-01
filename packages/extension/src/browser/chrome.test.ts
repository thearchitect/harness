// A browser harness runs: one that dies at launch is an error at once, even while a child of it
// keeps the protocol's pipe open (Chrome's helpers do); the relay a model reaches it through.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { WebSocket } from "ws";
import { withinCallLimit } from "./browser.ts";
import { browserFonts } from "./host.ts";
import { Chrome, type Message } from "./chrome.ts";
import { Relay } from "./relay.ts";

const root = mkdtempSync(join(tmpdir(), "chrome-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("the browsers get the bundle's fonts where the system has no fontconfig (Chrome aborts without one), and only there", () => {
  const none = join(root, "no-fonts.conf");
  assert.deepEqual(browserFonts({}, "/bundle/fonts.conf", none), { FONTCONFIG_FILE: "/bundle/fonts.conf" });
  assert.deepEqual(browserFonts({ FONTCONFIG_FILE: "/mine.conf" }, "/bundle/fonts.conf", none), {}, "one named stays");
  assert.deepEqual(browserFonts({}, undefined, none), {}, "none bundled (macOS)");
  const system = join(root, "fonts.conf");
  writeFileSync(system, "<fontconfig/>");
  assert.deepEqual(browserFonts({}, "/bundle/fonts.conf", system), {}, "the system's");
});

test("a call ends within its limit, with why; one that ends in time is its result", async () => {
  assert.equal(await withinCallLimit(Promise.resolve("done"), 1_000), "done");
  await assert.rejects(withinCallLimit(new Promise(() => undefined), 20), /the script did not end within 0 s; it goes on in its page/);
});

test("a browser that dies at launch is told at once, with what it wrote, while its child keeps the pipe", async () => {
  const fake = join(root, "dying-browser");
  // its child inherits the pipe's ends and outlives it, as a helper of Chrome does
  writeFileSync(fake, "#!/bin/sh\nsleep 30 &\necho 'the end of the browser' >&2\nkill -ABRT $$\n");
  chmodSync(fake, 0o755);
  await assert.rejects(Chrome.launch({ executable: fake, args: [], spawner: undefined, env: process.env }), /the browser did not start[\s\S]*the end of the browser/);
});

/** A browser of the protocol's messages only: what the relay sends it, what it is made to say. */
function fakeChrome() {
  const sent: Message[] = [];
  let relay: ((message: Message, raw: string) => void) | undefined;
  const chrome = {
    alive: true,
    send: async (method: string, params: Record<string, unknown> = {}) => {
      sent.push({ method, params });
      return method === "Target.attachToTarget" ? { sessionId: "S-shown" } : {};
    },
    connect: (listener: (message: Message, raw: string) => void) => {
      relay = listener;
      return { write: (raw: string) => sent.push(JSON.parse(raw) as Message), end: () => (relay = undefined) };
    },
    onExit: () => undefined,
  } as unknown as Chrome;
  const say = (message: Message): void => relay?.(message, JSON.stringify(message));
  return { chrome, sent, say };
}

test("the relay (chosen): the user's socket alone; Patchright sees the tabs shown to it, its auto-attaching answered here, what it attached detached after", async () => {
  const { chrome, sent, say } = fakeChrome();
  const socket = join(root, "relay.sock");
  const relay = await Relay.open(chrome, socket, "chosen", async () => "T-made");
  assert.equal(statSync(socket).mode & 0o777, 0o600);

  const client = new WebSocket(relay.endpoint);
  const received: Message[] = [];
  client.on("message", (data) => received.push(JSON.parse(data.toString()) as Message));
  await new Promise((resolve) => client.once("open", resolve));
  const next = (): Promise<Message> => new Promise((resolve) => client.once("message", (data) => resolve(JSON.parse(data.toString()) as Message)));

  // auto-attaching is answered here, never passed on
  let answer = next();
  client.send(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } }));
  assert.deepEqual(await answer, { id: 1, result: {} });
  assert.ok(!sent.some((message) => message.method === "Target.setAutoAttach"));

  // the host's own session is not Patchright's; a tab shown to it is
  say({ method: "Target.attachedToTarget", params: { sessionId: "S-host", targetInfo: { targetId: "T-operator" } } });
  await relay.show("T-own");
  answer = next();
  say({ method: "Target.attachedToTarget", params: { sessionId: "S-own", targetInfo: { targetId: "T-own" } } });
  assert.equal(((await answer).params as { sessionId: string }).sessionId, "S-own");
  say({ method: "Runtime.consoleAPICalled", sessionId: "S-host", params: {} });
  answer = next();
  say({ method: "Page.loadEventFired", sessionId: "S-own", params: {} });
  assert.equal((await answer).method, "Page.loadEventFired");
  assert.ok(!received.some((message) => message.sessionId === "S-host" || (message.params as { sessionId?: string } | undefined)?.sessionId === "S-host"), "the host's session stays the host's");

  // a tab Patchright makes is made by the host
  answer = next();
  client.send(JSON.stringify({ id: 2, method: "Target.createTarget", params: { url: "about:blank" } }));
  assert.deepEqual(await answer, { id: 2, result: { targetId: "T-made" } });

  // gone: no auto-attaching, its sessions detached
  client.close();
  assert.equal(await relay.close(), 1);
  assert.ok(sent.some((message) => message.method === "Target.setAutoAttach" && (message.params as { autoAttach: boolean }).autoAttach === false));
  assert.ok(sent.some((message) => message.method === "Target.detachFromTarget" && (message.params as { sessionId: string }).sessionId === "S-own"));
});

test("the relay tells what Patchright still waits for on a tab shown to it: its attachment, its commands on it not answered", async () => {
  const { chrome, say } = fakeChrome();
  const relay = await Relay.open(chrome, join(root, "waiting.sock"), "chosen", async () => "T-made");
  const client = new WebSocket(relay.endpoint);
  await new Promise((resolve) => client.once("open", resolve));
  /** The answer of Patchright's command `id` (the events passed to it meanwhile aside). */
  const answerOf = (id: number): Promise<Message> =>
    new Promise((resolve) => {
      const read = (data: Buffer): void => {
        const message = JSON.parse(data.toString()) as Message;
        if (message.id === id) {
          client.off("message", read);
          resolve(message);
        } else {
          // an event, or another answer
        }
      };
      client.on("message", read);
    });

  // shown, its attachment not come yet
  await relay.show("T-own");
  assert.deepEqual(relay.waiting("T-own"), { sessions: 0, expected: true, unanswered: [] });

  // attached: Patchright's commands on it, one answered
  say({ method: "Target.attachedToTarget", params: { sessionId: "S-own", targetInfo: { targetId: "T-own" } } });
  client.send(JSON.stringify({ id: 1, method: "Page.enable", sessionId: "S-own" }));
  client.send(JSON.stringify({ id: 2, method: "Page.getFrameTree", sessionId: "S-own" }));
  // answered here, after the two taken in: they are pending by then
  const made = answerOf(3);
  client.send(JSON.stringify({ id: 3, method: "Target.createTarget", params: { url: "about:blank" } }));
  await made;
  const enabled = answerOf(1);
  say({ id: 1, sessionId: "S-own", result: {} });
  await enabled;
  assert.deepEqual(relay.waiting("T-own"), { sessions: 1, expected: false, unanswered: ["Page.getFrameTree"] });
  assert.deepEqual(relay.waiting("T-other"), { sessions: 0, expected: false, unanswered: [] });

  client.close();
  await relay.close();
});
