// The user's hub on this machine, as a client process (a TUI, `harness app`) reaches it: the
// hub under its socket (a service, or another window holding it), or a hub inside this process.
//
// The first client finds no hub and holds one: it runs it in its own process, in a thread of its own
// (hub-worker.ts: the hub's work never shares the window's thread), listening on the socket for the
// user's clients — the holder's own window among them. When the holder exits, the others lose the hub together and
// elect a new holder: each tries to create the lock file (`run/hub.lock`, with its PID);
// the one that does holds the hub, the rest connect to its socket once it listens. A lock whose
// process is gone is left over from a crash and removed; so is one whose process lives on but has
// not listened for longer than an election takes (a window killed and stuck in its exit: macOS keeps
// such a process, which never listens again). A holder starting its hub renews its lock every second
// until it listens: a busy machine's slow start is never taken for one stuck. A hub that is a service (`harness hub`) is never
// replaced: its clients wait for its supervisor to start it again.

import { existsSync, mkdirSync, statSync, utimesSync, watch } from "node:fs";
import { Worker } from "node:worker_threads";
import { entry } from "#protocol/app-root.ts";
import type { HubHost, Transport } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { socketAlive, socketPath } from "./endpoints/unix.ts";
import { unixTransport } from "./endpoints/transports.ts";
import type { FromHubWorker, HeldHubConfig, HubWorkerData, ToHubWorker } from "./hub-worker.ts";
import { createLock, lockIdentity, lockNonce, removeLock } from "./lockfile.ts";

/**
 * How long a holder's lock may go unrenewed (a starting holder renews it: LOCK_RENEW_MS) before a
 * client whose socket does not answer takes it as abandoned. A client waits twice as long before it
 * gives up (and retries).
 */
const ELECTION_MS = 10_000;

/** How often a holder starting its hub renews its lock. */
const LOCK_RENEW_MS = 1000;

export type LocalHubOptions = {
  home: string;
  name: string;
  harnessVersion: string;
  /** More of the held hub's configuration (data: its thread gets a clone). */
  hub?: Partial<HeldHubConfig>;
  /** How long a holder has to listen (ELECTION_MS; the tests' shorter). */
  electionMs?: number;
  /**
   * The held hub's thread ended without being closed (it failed). Its agents and terminals are
   * processes of this process that outlive a thread: the holder ends its process (as a failure of a
   * hub in its own thread did), so they end with it and the user's other windows elect a new holder.
   */
  onLost?: (reason: string) => void;
};

/** What quitting a holder would stop: its hub's working agents and its clients. */
export type HubActivity = { running: number; otherClients: number };

/**
 * Why this client cannot use the local node: another harness version runs it (the operator closes
 * that window or restarts the service); undefined when the versions match.
 */
export function versionProblem(client: string, welcome: { hub: string; harness: string; host: HubHost; pid: number }): string | undefined {
  if (welcome.harness === client) {
    return undefined;
  } else {
    const holder = welcome.host === "client" ? `held by window PID ${welcome.pid}` : "a service";
    return `harness ${client}: hub ${welcome.hub} runs harness ${welcome.harness} (${holder}); close it or restart the service`;
  }
}

/**
 * What quitting a window asks first: nothing for a client of another holder or of a service, nor
 * for a holder whose hub has no working agents and no other windows; otherwise what stops with it.
 */
export function quitQuestion(activity: { running: number; otherClients: number } | undefined): string | undefined {
  if (activity === undefined || (activity.running === 0 && activity.otherClients === 0)) {
    return undefined;
  } else {
    return `Quitting stops ${activity.running} running agents (${activity.otherClients} other windows use this hub)`;
  }
}

/** How often a service waiting for a window's hub looks whether its holder still lives (a holder gone without a word). */
const HOLDER_LOOK_MS = 5000;

/**
 * A service started while a window holds this user's hub (the window's hub listens on the socket):
 * resolves once nothing listens there any more. It waits for the run directory to change (the
 * holder's lock and socket go when it closes) and looks now and then whether the holder's process
 * still lives — never by asking the hub itself, which would log every look as a client.
 */
export async function untilNoHolder(home: string): Promise<void> {
  const socket = socketPath(home);
  const { run, hubLock } = layoutOf(home);
  mkdirSync(run, { recursive: true, mode: 0o700 });
  while (await socketAlive(socket)) {
    await new Promise<void>((done) => {
      const watcher = watch(run, () => finish());
      const look = setInterval(() => {
        const identity = lockIdentity(hubLock);
        const owner = identity !== undefined ? Number.parseInt(identity, 10) : Number.NaN;
        if (!Number.isInteger(owner) || !alive(owner)) {
          finish(); // no holder, or one gone: the socket is looked at again
        } else {
          // its holder lives: it holds the hub still
        }
      }, HOLDER_LOOK_MS);
      function finish(): void {
        watcher.close();
        clearInterval(look);
        done();
      }
    });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class LocalHub {
  private readonly options: LocalHubOptions;
  private readonly socket: string;
  private readonly lock: string;
  private readonly electionMs: number;
  /**
   * The abandoned lock this process took over, until the hub it holds logs it: its age then, its age
   * when this process first found it, and at which look at the node it was taken.
   */
  private takenOver: { pid: number; ageMs: number; firstAgeMs: number; looks: number } | undefined;
  /** The looks at the node of the transport being made: the first finds a free or abandoned lock, later ones waited for a holder. */
  private looks = 0;
  /** The age of the lock another process held when this transport first found it. */
  private firstAge: number | undefined;
  /** The lock this process made (its identity): given up only if it is still that one. */
  private ownLock: string | undefined;
  private held:
    | { worker: Worker; asked: Map<number, (activity: HubActivity) => void>; measured: Map<number, (heapUsed: number | undefined) => void>; closed: Promise<void>; closing: boolean }
    | undefined;
  private asking = 0;
  /** The host of the hub this process last connected to (a service is waited for, never replaced). */
  private lastHost: HubHost | undefined;

  constructor(options: LocalHubOptions) {
    this.options = options;
    this.socket = socketPath(options.home);
    this.lock = layoutOf(options.home).hubLock;
    this.electionMs = options.electionMs ?? ELECTION_MS;
  }

  /** Whether this process holds the hub. */
  get holds(): boolean {
    return this.held !== undefined;
  }

  /** What the held hub runs now (its working agents, its clients); undefined when this process holds none. */
  async activity(): Promise<HubActivity | undefined> {
    const held = this.held;
    if (held === undefined) {
      return undefined;
    } else {
      this.asking += 1;
      const id = this.asking;
      return await new Promise<HubActivity>((resolve) => {
        held.asked.set(id, resolve);
        held.worker.postMessage({ type: "activity", id } satisfies ToHubWorker);
      });
    }
  }

  /** The held hub's heap in use after a collection in its thread (a test's probe: tui/memory-probe.ts); undefined when this process holds none. */
  async memory(): Promise<number | undefined> {
    const held = this.held;
    if (held === undefined) {
      return undefined;
    } else {
      this.asking += 1;
      const id = this.asking;
      return await new Promise<number | undefined>((resolve) => {
        held.measured.set(id, resolve);
        held.worker.postMessage({ type: "memory", id } satisfies ToHubWorker);
      });
    }
  }

  /** What a connection's welcome said of the hub (its host). */
  observe(host: HubHost): void {
    this.lastHost = host;
  }

  /**
   * A transport to the node by its socket: another holder's, a service's, or — when nobody holds the
   * node and this process wins the lock — the hub held here, in its own thread.
   */
  async transport(): Promise<Transport> {
    const deadline = Date.now() + 2 * this.electionMs;
    this.looks = 0;
    this.firstAge = undefined;
    for (;;) {
      this.looks += 1;
      if (await socketAlive(this.socket)) {
        return await unixTransport(this.socket);
      } else if (this.lastHost === "service") {
        throw new Error(`hub ${this.options.name} (a service) is not listening on ${this.socket}: its supervisor starts it again`);
      } else if (this.acquire(true)) {
        await this.hold();
      } else if (Date.now() > deadline) {
        throw new Error(`hub ${this.options.name}: another window holds its lock but does not listen on ${this.socket}`);
      } else {
        // another window is starting the node: its socket comes up shortly
        await new Promise((resolve) => setTimeout(resolve, 100 + Math.random() * 200));
      }
    }
  }

  /**
   * Creates the lock file with this process's PID. An abandoned lock is removed first: its process
   * is gone, or (`silent`: the socket was just found not to answer) it lives on but has not listened
   * for longer than an election takes.
   */
  private acquire(silent: boolean): boolean {
    mkdirSync(layoutOf(this.options.home).run, { recursive: true, mode: 0o700 });
    // its PID, then its nonce (the lock's identity)
    const content = `${process.pid} ${lockNonce()}`;
    if (createLock(this.lock, content)) {
      this.ownLock = content;
      return true;
    } else {
      // judged as it is now, and taken away only if it is still that one (lockfile.ts)
      const identity = lockIdentity(this.lock);
      const owner = identity !== undefined ? Number.parseInt(identity, 10) : Number.NaN;
      // gone between the two reads: as young (its place is tried again below)
      const age = identity !== undefined && existsSync(this.lock) ? Date.now() - statSync(this.lock).mtimeMs : 0;
      this.firstAge ??= age;
      if (identity === undefined) {
        return this.acquire(silent); // gone meanwhile: the place is free again
      } else if (!Number.isInteger(owner) || owner === process.pid || !alive(owner)) {
        removeLock(this.lock, identity);
        return this.acquire(false);
      } else if (silent && age > this.electionMs) {
        // its process lives on but never listened in time: it holds nothing (the hub held next logs it)
        this.takenOver = { pid: owner, ageMs: Math.round(age), firstAgeMs: Math.round(this.firstAge ?? age), looks: this.looks };
        removeLock(this.lock, identity);
        return this.acquire(false);
      } else {
        return false; // its holder is starting the hub: its socket comes up shortly
      }
    }
  }

  /** Gives up the lock this process made; another process's lock in its place stays (it took ours over). */
  private giveUpLock(): void {
    const own = this.ownLock;
    this.ownLock = undefined;
    if (own !== undefined) {
      removeLock(this.lock, own);
    } else {
      // none made by this process
    }
  }

  /** Starts the hub in its own thread; resolves once it listens on the socket. */
  private async hold(): Promise<void> {
    const data: HubWorkerData = {
      config: { name: this.options.name, dataDir: this.options.home, harnessVersion: this.options.harnessVersion, ...this.options.hub },
      socket: this.socket,
      ...(this.takenOver !== undefined ? { takenOver: this.takenOver } : {}),
    };
    this.takenOver = undefined;
    // the lock renewed while the hub starts: its age tells a stuck holder, not a slow start
    const renewing = setInterval(() => this.renewLock(), LOCK_RENEW_MS);
    const worker = new Worker(entry("hub-worker"), { workerData: data });
    const asked = new Map<number, (activity: HubActivity) => void>();
    const measured = new Map<number, (heapUsed: number | undefined) => void>();
    let markClosed = (): void => undefined;
    const closed = new Promise<void>((resolve) => (markClosed = resolve));
    const held = { worker, asked, measured, closed, closing: false };

    await new Promise<void>((resolve, reject) => {
      worker.on("message", (message: FromHubWorker) => {
        switch (message.type) {
          case "listening":
            this.held = held;
            this.lastHost = "client";
            resolve();
            break;
          case "failed":
            reject(new Error(message.message));
            break;
          case "activity":
            asked.get(message.id)?.({ running: message.running, otherClients: message.otherClients });
            asked.delete(message.id);
            break;
          case "memory":
            measured.get(message.id)?.(message.heapUsed);
            measured.delete(message.id);
            break;
          default:
            throw new Error(`unknown message from the hub's thread: ${JSON.stringify(message satisfies never)}`);
        }
      });
      worker.on("error", (error) => reject(error));
      worker.on("exit", (code) => {
        const wasHeld = this.held === held;
        if (wasHeld) {
          this.held = undefined;
        } else {
          // never held, or replaced
        }
        for (const answer of asked.values()) {
          answer({ running: 0, otherClients: 0 });
        }
        asked.clear();
        for (const answer of measured.values()) {
          answer(undefined);
        }
        measured.clear();
        if (!held.closing) {
          // it failed: the lock goes, so the election (this window's reconnect among them) holds a new hub
          this.giveUpLock();
          reject(new Error(`the hub's thread ended (code ${code}) before it listened`));
          if (wasHeld) {
            this.options.onLost?.(`the hub's thread ended (code ${code})`);
          } else {
            // it never listened: the caller learns it from the rejection
          }
        } else {
          // closed on purpose
        }
        markClosed();
      });
    })
      .catch((error: unknown) => {
        this.giveUpLock();
        throw error;
      })
      .finally(() => clearInterval(renewing));
  }

  /** Renews this process's lock (its age a holder's silence): never another process's lock in its place. */
  private renewLock(): void {
    const own = this.ownLock;
    if (own !== undefined && lockIdentity(this.lock) === own) {
      const now = new Date();
      utimesSync(this.lock, now, now);
    } else {
      // none of this process's: nothing to renew
    }
  }

  /** Stops the hub this process holds and gives its lock up (the user's other windows elect a holder). */
  async close(): Promise<void> {
    const held = this.held;
    if (held !== undefined) {
      held.closing = true;
      held.worker.postMessage({ type: "close" } satisfies ToHubWorker);
      await held.closed;
      this.giveUpLock();
    } else {
      // a client of another holder or of a service
    }
  }
}
