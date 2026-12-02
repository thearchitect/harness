// A machine of several users (the Fly image): each user's hub behind one router, at one address.
// A device pairs through it by its hub's code and reaches that hub — by its token, or a browser by
// its cookie — and works there; another route's credentials reach nothing. The machine sleeps
// only when nobody is connected and every hub has been idle long enough: a connected device or an
// agent at work keeps it up.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { WebSocket } from "ws";
import { HubConnection } from "#client/connection.ts";
import { wsTransport } from "#client/ws-transport.ts";
import { redeemPairing } from "#cli/admin.ts";
import { IDLE_MARK_EVERY_MS } from "#hub/hub.ts";
import { startRouter, type Router } from "#hub/router.ts";
import { ManualClock } from "#protocol/clock.ts";
import { decodeRecord, encodeRecord } from "#protocol/framing.ts";
import type { HubFrame, Transport } from "#protocol/hub.ts";
import { createStand, nextRecord, type Stand, type StandOptions } from "#testkit/stand/stand.ts";

const MINUTE = 60_000;

/** A WebSocket with a browser's headers (its cookie, its page's origin): what the browser sends by itself. */
function browserTransport(url: string, headers: Record<string, string>): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url}/ws`, { headers });
    const frames = new Set<(frame: HubFrame) => void>();
    const closes = new Set<(reason: string) => void>();
    socket.on("open", () =>
      resolve({
        send: (frame) => socket.send(encodeRecord(frame)),
        onFrame: (listener) => frames.add(listener),
        onClose: (listener) => closes.add(listener),
        close: () => socket.close(),
      }),
    );
    socket.on("message", (data) => {
      const decoded = decodeRecord(String(data));
      if (decoded.ok) {
        for (const listener of frames) {
          listener(decoded.record as HubFrame);
        }
      } else {
        // not a frame: the hub never sends one
      }
    });
    socket.on("close", () => {
      for (const listener of closes) {
        listener("closed");
      }
    });
    socket.on("error", reject);
  });
}

/** Waits for a fact the code under test exposes no event for; the timeout only guards against a hang. */
async function until(fact: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!fact()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

type Machine = { stands: Record<"artem" | "oksana", Stand>; locals: Record<"artem" | "oksana", HubConnection>; router: Router; base: string; events: { event: string; [key: string]: unknown }[] };

describe("several users' hubs behind one router", () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  after(async () => {
    for (const cleanup of cleanups.reverse()) {
      await cleanup();
    }
  });

  /** artem's and oksana's hubs on loopback, the router in front, each hub's links at the router's address. */
  async function machine(options: { clock?: ManualClock; markers?: Record<"artem" | "oksana", string>; web?: string } = {}): Promise<Machine> {
    const stand = async (name: "artem" | "oksana"): Promise<Stand> => {
      const created = await createStand({ name, route: name, ...(options.clock !== undefined ? { clock: options.clock } : {}), ...(options.markers !== undefined ? { idleMarker: options.markers[name] } : {}) } satisfies StandOptions);
      cleanups.push(() => created.down());
      return created;
    };
    const stands = { artem: await stand("artem"), oksana: await stand("oksana") };
    const locals = { artem: await stands.artem.connect(), oksana: await stands.oksana.connect() };
    const address = async (name: "artem" | "oksana"): Promise<string> => {
      await locals[name].request("hub_network_set", { enabled: true, listen: "127.0.0.1:0" });
      return `127.0.0.1:${stands[name].hub.network.address()?.port ?? 0}`;
    };
    const events: Machine["events"] = [];
    const router = await startRouter(
      { listen: "127.0.0.1:0", proxy: false, routes: { artem: await address("artem"), oksana: await address("oksana") }, ...(options.markers !== undefined ? { sleep: { minutes: 10, markers: options.markers } } : {}) },
      options.web,
      { ...(options.clock !== undefined ? { clock: options.clock } : {}), log: (event, fields) => events.push({ event, ...fields }) },
    );
    cleanups.push(() => router.close());
    const base = `http://127.0.0.1:${router.address().port}`;
    await locals.artem.request("hub_network_set", { url: base });
    await locals.oksana.request("hub_network_set", { url: base });
    return { stands, locals, router, base, events };
  }

  test("each user's device pairs at the one address and works on its own hub; another route's credentials reach nothing", async () => {
    const web = mkdtempSync(join(tmpdir(), "web-"));
    writeFileSync(join(web, "index.html"), "<p>the app</p>");
    const { stands, locals, base } = await machine({ web });
    const ws = base.replace(/^http/, "ws");
    stands.artem.script([{ toolCalls: [{ name: "bash", args: { command: "echo on-artem" } }] }, { text: "done" }]);

    const forArtem = await locals.artem.request("device_pair", { name: "laptop" });
    assert.match(forArtem.link ?? "", new RegExp(`^${base}/#pair=artem\\.`), "the link: the router's address, the hub's route");
    const forOksana = await locals.oksana.request("device_pair", { name: "phone" });
    const laptop = await redeemPairing(ws, forArtem.code);
    const phone = await redeemPairing(ws, forOksana.code);
    assert.deepEqual([laptop.device, phone.device], ["laptop", "phone"]);

    const artem = await HubConnection.open(await wsTransport(ws), "test", laptop.token);
    cleanups.push(() => artem.close());
    const oksana = await HubConnection.open(await wsTransport(ws), "test", phone.token);
    cleanups.push(() => oksana.close());
    assert.deepEqual([artem.welcome?.hub, oksana.welcome?.hub], ["artem", "oksana"]);

    const { agent } = await artem.request("agent_start", { cwd: stands.artem.project });
    await artem.request("agent_attach", { agent: agent.id, level: "full" });
    const ended = nextRecord(artem, agent.id, (record) => record.type === "tool_execution_end");
    await artem.call(agent.id, { type: "harness_prompt", text: "go", mode: "plan" });
    assert.match(JSON.stringify((await ended).result), /on-artem/, "a turn on artem's hub, both ways through the router");
    assert.deepEqual((await oksana.request("agents_list", {})).agents, [], "oksana's hub has none of artem's agents");

    const secret = laptop.token.slice("artem.".length);
    await assert.rejects(HubConnection.open(await wsTransport(ws), "test", `oksana.${secret}`), /unknown device token/, "oksana's hub knows no artem's token");
    await assert.rejects(HubConnection.open(await wsTransport(ws), "test", `nobody.${secret}`), /unknown device token/, "no such route");
    await assert.rejects(HubConnection.open(await wsTransport(ws), "test", secret), /unknown device token/, "no route at all");
    const spare = await locals.oksana.request("device_pair", {});
    await assert.rejects(redeemPairing(ws, spare.code.replace(/^oksana\./, "artem.")), /unknown pairing code/);
    assert.equal(await (await fetch(`${base}/sessions/x`)).text(), "<p>the app</p>", "the app's web build at any path");
  });

  test("a browser pairs at the one address by its cookie, comes back by it to its hub, and unpairs", async () => {
    const { locals, base } = await machine();
    const pairing = await locals.oksana.request("device_pair", { name: "Safari" });
    const answer = await fetch(`${base}/pair`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ code: pairing.code, cookie: true }) });
    assert.equal(answer.status, 200);
    const cookie = /harness_device=[^;]+/.exec(answer.headers.get("set-cookie") ?? "")?.[0];
    assert.match(cookie ?? "", /^harness_device=oksana\./, "the browser's token is an HttpOnly cookie with the hub's route");

    const browser = await HubConnection.open(await browserTransport(base.replace(/^http/, "ws"), { cookie: cookie ?? "", origin: base }), "web");
    assert.equal(browser.welcome?.hub, "oksana");
    browser.close();

    const unpaired = await fetch(`${base}/unpair`, { method: "POST", headers: { cookie: cookie ?? "", origin: base } });
    assert.match(unpaired.headers.get("set-cookie") ?? "", /harness_device=;.*Max-Age=0/);
    assert.deepEqual((await locals.oksana.request("hub_status", {})).devices, [], "the device is revoked on its hub");
  });

  test("the machine sleeps when nobody is connected and both hubs have been idle for its minutes", async () => {
    const clock = new ManualClock(Date.parse("2026-12-01T00:00:00Z"));
    const dir = mkdtempSync(join(tmpdir(), "idle-"));
    const markers = { artem: join(dir, "artem"), oksana: join(dir, "oksana") };
    const { locals, router, base, events } = await machine({ clock, markers });
    let asleep = false;
    void router.asleep.then(() => (asleep = true));
    const pairing = await locals.artem.request("device_pair", {});
    const { token } = await redeemPairing(base.replace(/^http/, "ws"), pairing.code);
    locals.artem.close();
    locals.oksana.close();

    const device = await HubConnection.open(await wsTransport(base.replace(/^http/, "ws")), "test", token);
    clock.advance(IDLE_MARK_EVERY_MS);
    assert.deepEqual([existsSync(markers.artem), existsSync(markers.oksana)], [false, true], "artem's hub has a client");
    clock.advance(30 * MINUTE);
    await new Promise(setImmediate);
    assert.equal(asleep, false, "a device is connected");

    device.close();
    await until(() => events.some((logged) => logged.event === "disconnect"), "the router to see the device go");
    clock.advance(IDLE_MARK_EVERY_MS);
    assert.equal(existsSync(markers.artem), true, "artem's hub is idle from now");
    clock.advance(9 * MINUTE);
    await new Promise(setImmediate);
    assert.equal(asleep, false, "artem's hub idle for less than ten minutes");
    clock.advance(2 * MINUTE);
    await new Promise(setImmediate);
    assert.equal(asleep, true);
  });

  test("an agent at work keeps its hub awake without any client", async () => {
    const clock = new ManualClock(Date.parse("2026-12-01T00:00:00Z"));
    const dir = mkdtempSync(join(tmpdir(), "idle-"));
    const marker = join(dir, "artem");
    const release = join(dir, "release");
    const stand = await createStand({ name: "artem", clock, idleMarker: marker });
    cleanups.push(() => stand.down());
    stand.script([{ toolCalls: [{ name: "bash", args: { command: `while [ ! -e ${release} ]; do sleep 0.05; done; echo released` } }] }, { text: "done" }]);
    const local = await stand.connect();
    const { agent } = await local.request("agent_start", { cwd: stand.project });
    await local.request("agent_attach", { agent: agent.id, level: "full" });
    const started = nextRecord(local, agent.id, (record) => record.type === "tool_execution_start");
    await local.call(agent.id, { type: "harness_prompt", text: "go", mode: "build" });
    await started;
    local.close();

    clock.advance(IDLE_MARK_EVERY_MS);
    assert.equal(existsSync(marker), false, "the agent works");
    writeFileSync(release, "");
    await until(() => stand.hub.activity().running === 0, "the run to end");
    clock.advance(IDLE_MARK_EVERY_MS);
    assert.equal(existsSync(marker), true, "idle once the run ended");
  });
});
