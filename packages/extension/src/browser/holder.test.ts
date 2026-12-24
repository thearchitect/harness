// The browser's holder (nix/browser-holder.c) with a stand-in for Chrome on its pipe
// (testkit/fakes/piped-chrome.ts): one client at a time, whole messages both ways whatever a client
// does, Chrome never held up without a client, the holder ending with Chrome and taking its run
// directory with it, the proxy beside it started first (Chrome once it listens) and again when it
// ends; with the real browser, a holder killed ends Chrome. Skipped without the development shell's holder (nix/check.sh gives one).

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";
import { readLogs } from "#hub/log-files.ts";
import type { LogRecord } from "#protocol/log.ts";
import { bundledBin, bundledBrowser } from "#testkit/capture/rasterize.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { connectHolder } from "./holder.ts";
import { holderPlace, readPid, type HolderPlace } from "./holder-place.ts";

const holder = bundledBin("browserHolder");
const skip = holder === undefined ? "no holder of the development shell (HARNESS_MANIFEST)" : false;
const fake = fileURLToPath(new URL("../../../testkit/src/fakes/piped-chrome.ts", import.meta.url));

const roots: string[] = [];
const running: ChildProcess[] = [];
after(() => {
  running.forEach((child) => child.kill("SIGKILL"));
  roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
});

type Held = { place: HolderPlace; child: ChildProcess; ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>; garbled: string; log: () => LogRecord[] };

/** A proxy that says it listens at once (the holder starts Chrome then), and ends with its input. */
const READY_PROXY = "process.stdout.write('ready\\n'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));";

/** A holder with the stand-in for Chrome (or `chrome`), listening (`listening: false`: as soon as it runs). */
async function hold(options: { proxy?: string[]; chrome?: string[]; listening?: boolean } = {}): Promise<Held> {
  const root = mkdtempSync(join(tmpdir(), "hh-"));
  roots.push(root);
  const place = holderPlace(root);
  mkdirSync(place.dir, { recursive: true, mode: 0o700 });
  mkdirSync(place.log, { recursive: true, mode: 0o700 }); // the host's, as it starts a holder
  if (options.proxy !== undefined) {
    writeFileSync(place.proxyCommand, options.proxy.map((part) => `${part}\0`).join(""));
  } else {
    // no proxy
  }
  const garbled = join(root, "garbled");
  const chrome = options.chrome ?? [process.execPath, fake];
  const child = spawn(holder as string, ["--dir", place.dir, "--log", place.log, "--", ...chrome], { env: { ...process.env, PIPED_CHROME_GARBLED: garbled }, stdio: "ignore" });
  running.push(child);
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  if (options.listening !== false) {
    await until(() => existsSync(place.socket), "the holder listens");
  } else {
    // the test waits for what it needs
  }
  return { place, child, ended, garbled, log: () => readLogs(join(root, "log"), { sources: ["browser-holder"] }) };
}

type Client = { socket: Socket; messages: Record<string, unknown>[]; closed: Promise<void> };

function client(place: HolderPlace): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = connect(place.socket);
    const messages: Record<string, unknown>[] = [];
    let pending = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      pending += chunk;
      let end = pending.indexOf("\0");
      while (end >= 0) {
        messages.push(JSON.parse(pending.slice(0, end)) as Record<string, unknown>);
        pending = pending.slice(end + 1);
        end = pending.indexOf("\0");
      }
    });
    socket.on("error", () => undefined);
    const closed = new Promise<void>((done) => socket.once("close", () => done()));
    socket.once("connect", () => resolve({ socket, messages, closed }));
    socket.once("error", reject);
  });
}

async function answer(to: Client, id: number): Promise<Record<string, unknown>> {
  await until(() => to.messages.some((message) => message.id === id), `the answer to ${id}`);
  return to.messages.find((message) => message.id === id) as Record<string, unknown>;
}

describe("the browser's holder", { skip }, () => {
  test("one client: another is closed at once; the client's messages reach Chrome whole, its half message dropped as it leaves", async () => {
    const held = await hold();
    const first = await client(held.place);
    const second = await client(held.place);
    await watched(second.closed, "the second client is closed");
    await until(() => held.log().some((record) => record.event === "client_refused"), "the refusal is logged");

    first.socket.write(`${JSON.stringify({ id: 1, method: "echo", params: { size: 3 } })}\0{"id":2,"meth`);
    await answer(first, 1);
    first.socket.end();
    await watched(first.closed, "the first client leaves");
    await until(() => held.log().some((record) => record.event === "message_dropped" && record.direction === "to_chrome"), "its half message is dropped");

    const third = await client(held.place);
    third.socket.write(`${JSON.stringify({ id: 3, method: "echo", params: { size: 2_000_000 } })}\0`);
    assert.equal(((await answer(third, 3)).result as { data: string }).data.length, 2_000_000, "a large message whole");
    assert.ok(!existsSync(held.garbled), "Chrome got no broken message");
    third.socket.write(`${JSON.stringify({ id: 4, method: "exit", params: { code: 0 } })}\0`);
    await watched(held.ended, "the holder ends");
  });

  test("without a client Chrome is never held up; a client that comes gets whole messages from its first", async () => {
    const held = await hold();
    const first = await client(held.place);
    // more than any pipe holds, said while no one listens
    first.socket.write(`${JSON.stringify({ id: 1, method: "burst", params: { count: 400, size: 100_000 } })}\0`);
    first.socket.end();
    await watched(first.closed, "the client leaves at once");
    const second = await client(held.place);
    second.socket.write(`${JSON.stringify({ id: 2, method: "echo", params: { size: 1 } })}\0`);
    await answer(second, 2);
    second.socket.write(`${JSON.stringify({ id: 3, method: "exit", params: { code: 0 } })}\0`);
    await watched(held.ended, "the holder ends");
  });

  test("Chrome's end is the holder's: its code, its proxy told to end, its run directory gone, its log", async () => {
    const held = await hold({ proxy: [process.execPath, "-e", READY_PROXY] });
    await until(() => held.log().some((record) => record.event === "proxy_start"), "its proxy starts");
    const proxyPid = held.log().find((record) => record.event === "proxy_start")?.proxy as number;
    assert.equal(readPid(held.place.chromePid) !== undefined, true);
    const first = await client(held.place);
    first.socket.write(`${JSON.stringify({ id: 1, method: "exit", params: { code: 3 } })}\0`);
    assert.deepEqual(await watched(held.ended, "the holder ends"), { code: 3, signal: null });
    assert.ok(!existsSync(held.place.dir), "its run directory is gone");
    assert.throws(() => process.kill(proxyPid, 0), "its proxy ended");
    const events = held.log().map((record) => record.event);
    assert.deepEqual(
      events.filter((event) => ["holder_start", "proxy_start", "proxy_ready", "chrome_start", "chrome_exit", "holder_end"].includes(event)),
      ["holder_start", "proxy_start", "proxy_ready", "chrome_start", "chrome_exit", "holder_end"],
    );
  });

  test("Chrome starts once its proxy listens: the tabs it restores find it", async () => {
    const gates = mkdtempSync(join(tmpdir(), "hg-"));
    roots.push(gates);
    // says it listens once the test opens its gate
    // (its gate looked at once its watch is set: one opened before is not missed)
    const script = "const fs = require('fs'); const gate = process.argv[1] + '/open'; process.stdin.resume(); let said = false; const look = () => { if (!said && fs.existsSync(gate)) { said = true; watcher.close(); process.stdout.write('ready\\n'); } else { /* not yet, or said */ } }; const watcher = fs.watch(process.argv[1], look); look();";
    const held = await hold({ proxy: [process.execPath, "-e", script, gates], listening: false });
    const events = (): string[] => held.log().map((record) => record.event as string);
    await until(() => events().includes("proxy_wait"), "the holder waits for its proxy");
    // Chrome's start is after the wait, never during it
    assert.ok(!events().includes("chrome_start"), events().join(" "));
    writeFileSync(join(gates, "open"), "");
    await until(() => events().includes("chrome_start"), "Chrome starts");
    assert.ok(events().includes("proxy_ready") && events().indexOf("proxy_ready") < events().indexOf("chrome_start"), events().join(" "));
    await until(() => existsSync(held.place.socket), "the holder listens");
    const first = await client(held.place);
    first.socket.write(`${JSON.stringify({ id: 1, method: "exit", params: { code: 0 } })}\0`);
    await watched(held.ended, "the holder ends");
  });

  test("a proxy that ends before it listens: Chrome starts all the same", async () => {
    const held = await hold({ proxy: [process.execPath, "-e", "process.exit(3)"] });
    const events = held.log().map((record) => record.event as string);
    assert.ok(events.indexOf("proxy_not_ready") >= 0 && events.indexOf("proxy_not_ready") < events.indexOf("chrome_start"), events.join(" "));
    assert.equal(held.log().find((record) => record.event === "proxy_not_ready")?.why, "exit");
    const first = await client(held.place);
    first.socket.write(`${JSON.stringify({ id: 1, method: "exit", params: { code: 0 } })}\0`);
    await watched(held.ended, "the holder ends");
  });

  test("its proxy: started again at once when it gave way (exit 0), after a pause when it failed", async () => {
    // a proxy that tells it listens (its handlers set: a signal before them would kill it), and ends as it is told
    const ready = mkdtempSync(join(tmpdir(), "hp-"));
    roots.push(ready);
    const script = "process.stdin.resume(); process.on('SIGUSR2', () => process.exit(0)); process.on('SIGHUP', () => process.exit(5)); require('fs').writeFileSync(process.argv[1] + '/' + process.pid, ''); process.stdout.write('ready\\n');";
    const held = await hold({ proxy: [process.execPath, "-e", script, ready] });
    const starts = (): number[] => held.log().filter((record) => record.event === "proxy_start").map((record) => record.proxy as number);
    const listening = (count: number): boolean => starts().length === count && existsSync(join(ready, String(starts()[count - 1])));
    await until(() => listening(1), "its proxy starts");
    process.kill(starts()[0] as number, "SIGUSR2");
    await until(() => listening(2), "a new one at once");
    process.kill(starts()[1] as number, "SIGHUP");
    await until(() => listening(3), "a new one after its pause");
    const exits = held.log().filter((record) => record.event === "proxy_exit");
    assert.deepEqual(exits.map((record) => record.code), [0, 5]);
    held.child.kill("SIGTERM");
    await watched(held.ended, "the holder ends with its Chrome");
  });

  test("the real browser: its holder killed, Chrome ends by itself", { skip: bundledBrowser() === undefined ? "no bundle's browser" : false }, async () => {
    const root = mkdtempSync(join(tmpdir(), "hh-"));
    roots.push(root);
    const held = await hold({ chrome: [bundledBrowser() as string, "--remote-debugging-pipe", `--user-data-dir=${join(root, "profile")}`, "--headless=new", "--no-first-run", "--use-mock-keychain", "--password-store=basic", ...(process.platform === "linux" ? ["--no-sandbox"] : [])] });
    const chrome = readPid(held.place.chromePid) as number;
    held.child.kill("SIGKILL");
    await watched(held.ended, "the holder is killed");
    await until(() => {
      try {
        process.kill(chrome, 0);
        return false;
      } catch {
        return true;
      }
    }, "Chrome ends with its pipe");
    // what the killed holder left: taken for no holder, and removed, by the next host
    assert.ok(existsSync(held.place.socket));
    assert.equal(await connectHolder(held.place), undefined);
    assert.ok(!existsSync(held.place.dir), "its state is gone");
  });
});
