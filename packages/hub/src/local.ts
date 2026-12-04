// The user's hub on this machine, as a client process (a TUI, `harness web-app`) reaches it: the
// hub under its socket (a service, or another window holding it), or a hub inside this process.
//
// The first client finds no hub and holds one: it runs it in its own process and listens on the
// socket for the user's other clients. When the holder exits, the others lose the hub together and
// elect a new holder: each tries to create the lock file (`run/hub.lock`, with its PID);
// the one that does holds the hub, the rest connect to its socket once it listens. A lock whose
// process is gone is left over from a crash and removed; so is one whose process lives on but has
// not listened for longer than an election takes (a window killed and stuck in its exit: macOS keeps
// such a process, which never listens again). A hub that is a service (`harness hub`) is never
// replaced: its clients wait for its supervisor to start it again.

import { existsSync, mkdirSync, statSync } from "node:fs";
import type { Server } from "node:net";
import type { HubHost, Transport } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { listenUnix, socketAlive, socketPath } from "./endpoints/unix.ts";
import { inProcessTransport, unixTransport } from "./endpoints/transports.ts";
import { Hub, type HubConfig } from "./hub.ts";
import { createLock, lockIdentity, lockNonce, removeLock } from "./lockfile.ts";

/**
 * How long a holder has to listen after it takes the lock: a lock older than this whose socket does
 * not answer is abandoned. A client waits twice as long before it gives up (and retries).
 */
const ELECTION_MS = 10_000;

export type LocalHubOptions = {
  home: string;
  name: string;
  harnessVersion: string;
  /** More of the held hub's configuration (the test stand's agents). */
  hub?: Partial<HubConfig>;
  /** How long a holder has to listen (ELECTION_MS; the tests' shorter). */
  electionMs?: number;
};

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
  /** The abandoned lock this process took over, until the hub it holds logs it. */
  private takenOver: { pid: number; ageMs: number } | undefined;
  /** The lock this process made (its identity): given up only if it is still that one. */
  private ownLock: string | undefined;
  private held: { hub: Hub; server: Server } | undefined;
  /** The host of the hub this process last connected to (a service is waited for, never replaced). */
  private lastHost: HubHost | undefined;

  constructor(options: LocalHubOptions) {
    this.options = options;
    this.socket = socketPath(options.home);
    this.lock = layoutOf(options.home).hubLock;
    this.electionMs = options.electionMs ?? ELECTION_MS;
  }

  /** The hub this process holds, if it does. */
  get hub(): Hub | undefined {
    return this.held?.hub;
  }

  /** What a connection's welcome said of the hub (its host). */
  observe(host: HubHost): void {
    this.lastHost = host;
  }

  /**
   * A transport to the node: this process's own; the socket's; or, when nobody holds the node and
   * this process wins the lock, a hub held here.
   */
  async transport(): Promise<Transport> {
    const deadline = Date.now() + 2 * this.electionMs;
    for (;;) {
      if (this.held !== undefined) {
        return inProcessTransport(this.held.hub);
      } else if (await socketAlive(this.socket)) {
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
      if (identity === undefined) {
        return this.acquire(silent); // gone meanwhile: the place is free again
      } else if (!Number.isInteger(owner) || owner === process.pid || !alive(owner)) {
        removeLock(this.lock, identity);
        return this.acquire(false);
      } else if (silent && age > this.electionMs) {
        // its process lives on but never listened in time: it holds nothing (the hub held next logs it)
        this.takenOver = { pid: owner, ageMs: Math.round(age) };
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

  private async hold(): Promise<void> {
    const hub = new Hub({
      name: this.options.name,
      dataDir: this.options.home,
      harnessVersion: this.options.harnessVersion,
      ...this.options.hub,
      host: "client",
      restart: () => this.restart(),
    });
    try {
      this.held = { hub, server: await listenUnix(hub, this.socket) };
      this.lastHost = "client";
      if (this.takenOver !== undefined) {
        hub.telemetry.log({ event: "hub_lock_stale", ...this.takenOver });
        this.takenOver = undefined;
      } else {
        // the lock was free or its process gone
      }
    } catch (error) {
      await hub.close();
      this.giveUpLock();
      throw error;
    }
  }

  /** hub_restart of a held hub: its agents and processes stop, a new hub starts here (the lock stays). */
  private async restart(): Promise<void> {
    const held = this.held;
    if (held !== undefined) {
      this.held = undefined;
      held.server.close();
      await held.hub.close();
      await this.hold();
    } else {
      // not held here (closed meanwhile)
    }
  }

  /** Stops the hub this process holds and gives its lock up (the user's other windows elect a holder). */
  async close(): Promise<void> {
    const held = this.held;
    if (held !== undefined) {
      this.held = undefined;
      held.server.close();
      await held.hub.close();
      this.giveUpLock();
    } else {
      // a client of another holder or of a service
    }
  }
}
