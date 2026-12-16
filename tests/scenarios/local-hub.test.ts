// The local hub held by a client window (local.ts), with real processes: the first window holds
// it and the next connects; when the holder goes, exactly one of the others holds a new hub and the
// rest connect to it; a holder that lives on but never listens (a window stuck in its exit) loses
// its lock once it is older than an election; a service is waited for, never replaced; hub_restart
// starts the hub again in its holder; another version's hub is refused with the reason.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { listenUnix, socketPath } from "#hub/endpoints/unix.ts";
import { quitQuestion, versionProblem } from "#hub/local.ts";
import { Hub } from "#hub/hub.ts";
import { readLogs } from "#hub/log-files.ts";
import { layoutOf } from "#protocol/layout.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";

const WINDOW = fileURLToPath(new URL("../../packages/testkit/src/fakes/window.ts", import.meta.url));

type Welcome = { pid?: number; host?: string; holding?: boolean; harness?: string; error?: string };
type Activity = { running: number; otherClients: number };

class Window {
  readonly process: ChildProcess;
  readonly welcomes: Welcome[] = [];
  readonly errors: string[] = [];
  readonly activities: (Activity | null)[] = [];

  constructor(home: string, version = "test", electionMs?: number) {
    this.process = spawn(process.execPath, [WINDOW, home, version, ...(electionMs !== undefined ? [String(electionMs)] : [])], { stdio: ["pipe", "pipe", "inherit"] });
    createInterface({ input: this.process.stdout! }).on("line", (line) => {
      const reported = JSON.parse(line) as Welcome & { activity?: Activity | null };
      if (reported.pid !== undefined) {
        this.welcomes.push(reported);
      } else if (reported.activity !== undefined) {
        this.activities.push(reported.activity);
      } else {
        // an error of a connection attempt: the window tries again
        this.errors.push(reported.error ?? line);
      }
    });
  }

  /** The welcome after `count` earlier ones. */
  async welcome(count: number): Promise<Welcome> {
    await until(() => this.welcomes.length > count, `window ${this.process.pid}: a welcome after ${count}`);
    return this.welcomes[count] ?? {};
  }

  send(command: string): void {
    this.process.stdin!.write(`${command}\n`);
  }

  exited(): Promise<void> {
    return watched(
      new Promise((resolve) => (this.process.exitCode !== null || this.process.signalCode !== null ? resolve() : this.process.once("exit", () => resolve()))),
      `window ${this.process.pid}: its exit`,
    );
  }
}

const windows: Window[] = [];
function open(home: string, version?: string, electionMs?: number): Window {
  const window = new Window(home, version, electionMs);
  windows.push(window);
  return window;
}
const sleepers: ChildProcess[] = [];
after(() => {
  for (const window of windows) {
    window.process.kill("SIGKILL");
  }
  for (const sleeper of sleepers) {
    sleeper.kill("SIGKILL");
  }
});

function home(): string {
  // short: the socket's path is limited
  return mkdtempSync(join(tmpdir(), "ln-"));
}

test("the first window holds the hub, the next connects; when the holder quits, the other holds a new one", async () => {
  const dir = home();
  const a = open(dir);
  const first = await a.welcome(0);
  assert.equal(first.holding, true);
  assert.equal(first.host, "client");
  assert.equal(first.pid, a.process.pid);
  const b = open(dir);
  const second = await b.welcome(0);
  assert.equal(second.holding, false);
  assert.equal(second.pid, a.process.pid);

  a.send("quit");
  await a.exited();
  const moved = await b.welcome(1);
  assert.equal(moved.holding, true, JSON.stringify(b.welcomes));
  assert.equal(moved.pid, b.process.pid);
});

test("three windows lose a crashed holder together: exactly one holds a new hub, the other connects to it", async () => {
  const dir = home();
  const a = open(dir);
  await a.welcome(0);
  const b = open(dir);
  const c = open(dir);
  await b.welcome(0);
  await c.welcome(0);
  a.process.kill("SIGKILL"); // its lock stays behind with a PID that is gone
  const [nb, nc] = await Promise.all([b.welcome(1), c.welcome(1)]);
  assert.equal([nb, nc].filter((welcome) => welcome.holding === true).length, 1, JSON.stringify([nb, nc]));
  assert.equal(nb.pid, nc.pid);
});

test("a holder that lives on but never listens (stuck in its exit) loses its lock once older than an election; a fresh lock is waited for", async () => {
  const dir = home();
  // long enough that a window usually finds the lock young (its waiting path), never a verdict on its own
  const election = 5000;
  // a living process that holds the lock and listens on nothing, as a window killed mid-exit
  const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], { stdio: "ignore" });
  sleepers.push(sleeper);
  const lock = layoutOf(dir).hubLock;
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, String(sleeper.pid));

  // a fresh lock: its holder may be starting; the window takes it over only once it is older than an election
  const a = open(dir, "test", election);
  const held = await a.welcome(0);
  assert.equal(held.holding, true, JSON.stringify(a.welcomes));
  assert.equal(sleeper.exitCode, null, "its process lives on");
  const stale = readLogs(join(dir, "log"), { sources: ["hub"] }).find((record) => record.event === "hub_lock_stale");
  assert.equal(stale?.pid, sleeper.pid, "the hub's log tells whose lock it took");
  assert.ok(Number(stale?.ageMs) > election, `taken over once older than an election: ${JSON.stringify(stale)}`);
  if (Number(stale?.firstAgeMs) <= election) {
    // found young: its holder was waited for, the lock taken only once old
    assert.ok(Number(stale?.looks) > 1, `waited for its holder first: ${JSON.stringify(stale)}`);
  } else {
    // the window came to it already old (a loaded machine): taken at once, as an old lock is (below)
  }

  // an old lock: taken over at once
  a.send("quit");
  await a.exited();
  writeFileSync(lock, String(sleeper.pid));
  utimesSync(lock, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
  const b = open(dir, "test", 60_000);
  assert.equal((await b.welcome(0)).holding, true);
  const old = readLogs(join(dir, "log"), { sources: ["hub"] }).filter((record) => record.event === "hub_lock_stale").at(-1);
  assert.equal(old?.looks, 1, `taken over at its first look, not after an election's wait: ${JSON.stringify(old)}`);
});

test("hub_restart starts the hub again in its holder; its clients come back", async () => {
  const dir = home();
  const a = open(dir);
  await a.welcome(0);
  const b = open(dir);
  await b.welcome(0);
  b.send("restart");
  const [ra, rb] = await Promise.all([a.welcome(1), b.welcome(1)]);
  assert.equal(ra.holding, true);
  assert.equal(rb.pid, a.process.pid);
});

test("a service is waited for, never replaced: its clients come back to it", async () => {
  const dir = home();
  const start = async (): Promise<{ node: Hub; close(): Promise<void> }> => {
    const node = new Hub({ name: "default", dataDir: dir, harnessVersion: "test" });
    const server = await listenUnix(node, socketPath(dir));
    return {
      node,
      close: async () => {
        server.close();
        await node.close();
      },
    };
  };
  const service = await start();
  const a = open(dir);
  const first = await a.welcome(0);
  assert.deepEqual([first.host, first.holding], ["service", false]);
  const tried = a.errors.length;
  await service.close();
  // the window tried again and decided: it found no hub, and held none
  await until(() => a.errors.length > tried, "the window's attempt while the service is down");
  assert.equal(a.welcomes.length, 1, "no hub held while the service is down");
  const again = await start();
  const back = await a.welcome(1);
  assert.deepEqual([back.host, back.holding], ["service", false]);
  await again.close();
});

test("the held hub runs in a thread of its own: asked what it runs; when that thread fails, its process ends with it and another window holds a new hub", async () => {
  const dir = home();
  const a = open(dir);
  assert.equal((await a.welcome(0)).holding, true);
  const b = open(dir);
  await b.welcome(0);

  // its clients: the holder's own window and the other
  a.send("activity");
  await until(() => a.activities.length > 0, "the held hub's activity");
  assert.deepEqual(a.activities[0], { running: 0, otherClients: 2 });
  b.send("activity");
  await until(() => b.activities.length > 0, "a client's answer: it holds no hub");
  assert.equal(b.activities[0], null);

  // the thread fails: the holder's process ends (its agents' and terminals' processes with it), the other holds a new hub
  a.send("crash");
  await a.exited();
  assert.equal(a.process.exitCode, 1);
  const moved = await b.welcome(1);
  assert.equal(moved.holding, true);
  assert.equal(moved.pid, b.process.pid);
});

test("quitting the holder asks first while agents work or other windows use the hub", () => {
  assert.equal(quitQuestion(undefined), undefined, "a client of another holder or a service quits at once");
  assert.equal(quitQuestion({ running: 0, otherClients: 0 }), undefined);
  assert.equal(quitQuestion({ running: 2, otherClients: 1 }), "Quitting stops 2 running agents (1 other windows use this hub)");
  assert.match(quitQuestion({ running: 0, otherClients: 1 }) ?? "", /1 other windows/);
});

test("another version's hub is refused with what to do", () => {
  assert.equal(versionProblem("2", { hub: "default", harness: "2", host: "client", pid: 7 }), undefined);
  assert.equal(
    versionProblem("2", { hub: "default", harness: "1", host: "client", pid: 7 }),
    "harness 2: hub default runs harness 1 (held by window PID 7); close it or restart the service",
  );
  assert.match(versionProblem("2", { hub: "default", harness: "1", host: "service", pid: 7 }) ?? "", /\(a service\)/);
});
