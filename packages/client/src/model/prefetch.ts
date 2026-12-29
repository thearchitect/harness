// Loading ahead in the background (plan polish-3 D), the same for the TUI and the app: every session
// the operator may open is in the client's store, whole, before it is opened. In order: the active
// tab; the window's other tabs, most recently used first; then the stored sessions of the hubs'
// lists, most recently changed first. A tab's running agent is followed (live) and its older entries
// loaded to the beginning; a tab without one is read from its journal (journal_read) and read on when
// the journal grew or is of another generation (its list says; checked when the lists are read, at
// most once a minute). A session of the lists is only copied into the store (store/sync.ts): nothing
// of it is kept in memory. `ui.prefetch`: `all` (default), `tabs` (the window's tabs only), `off`.

import { RequestError } from "../connection.ts";
import { storedKey, type ClientModel } from "./client-model.ts";

export type PrefetchMode = "all" | "tabs" | "off";

/** A session to load: the hub, its id and folder, its running agent (if any), its file. */
export type PrefetchTarget = { hub: string; sessionId: string; cwd: string; agent: string | undefined; file: string | undefined };

/** How often stored sessions are checked for changes. */
export const PREFETCH_RECHECK_MS = 60_000;

export function prefetchMode(settings: Record<string, unknown>): PrefetchMode {
  const value = settings["ui.prefetch"];
  return value === "tabs" || value === "off" ? value : "all";
}

export class Prefetch {
  private readonly client: ClientModel;
  /** The window's tabs as targets, the active one first, then by use. */
  private readonly tabs: () => PrefetchTarget[];
  private readonly now: () => number;
  /** A session whose file the hub no longer has (`not_found`). */
  private readonly gone: (target: PrefetchTarget) => void;
  private running = false;
  private again = false;
  /** Sessions this pass loaded (for the log). */
  private loaded = 0;
  private listedAt = 0;
  private stopped = false;

  constructor(client: ClientModel, tabs: () => PrefetchTarget[], now: () => number, gone: (target: PrefetchTarget) => void) {
    this.client = client;
    this.tabs = tabs;
    this.now = now;
    this.gone = gone;
  }

  private readonly settledListeners = new Set<() => void>();

  /** Whether a pass runs now. */
  get busy(): boolean {
    return this.running;
  }

  /** Told whenever a pass ends with none to follow. */
  onSettled(listener: () => void): () => void {
    this.settledListeners.add(listener);
    return () => this.settledListeners.delete(listener);
  }

  /** Something changed (a tab, a connection, the active tab): a pass runs, or another after the current one. */
  kick(): void {
    if (this.stopped || prefetchMode(this.client.ui.values) === "off") {
      return;
    } else if (this.running) {
      this.again = true;
    } else {
      this.running = true;
      const started = this.now();
      void this.pass()
        .then(() => this.client.log.info("prefetch_pass", { ms: this.now() - started, sessions: this.loaded }))
        // a hub gone meanwhile: the next pass tries again
        .catch((error: unknown) => this.client.log.warn("prefetch_pass", { ms: this.now() - started, error: error instanceof Error ? error.message : String(error) }))
        .finally(() => {
          this.loaded = 0;
          this.running = false;
          if (this.again) {
            this.again = false;
            this.kick();
          } else {
            // done until something changes
            for (const listener of this.settledListeners) {
              listener();
            }
          }
        });
    }
  }

  stop(): void {
    this.stopped = true;
  }

  private async pass(): Promise<void> {
    // the hubs' lists first (at most once a minute): the tabs' names at once, and the files' mtimes
    // that say which stored sessions changed
    const now = this.now();
    const listing = now - this.listedAt >= PREFETCH_RECHECK_MS;
    const listed = listing ? await this.listed() : [];
    this.listedAt = listing ? now : this.listedAt;
    for (const target of this.tabs()) {
      await this.loadOne(target, "tab");
    }
    if (prefetchMode(this.client.ui.values) === "all") {
      for (const target of listed) {
        if (this.stopped) {
          return;
        } else {
          await this.loadOne(target, "listed");
        }
      }
    } else {
      // the window's tabs only, or the lists were read a moment ago
    }
  }

  /** The stored sessions of every connected hub, most recently changed first (the lists kept: ClientModel.listed). */
  private async listed(): Promise<PrefetchTarget[]> {
    const lists = await Promise.all(
      [...this.client.connections.keys()]
        .filter((hub) => this.client.hubs.get(hub)?.state === "online")
        .map(async (hub) => (await this.client.readList(hub).catch(() => [])).map((session) => ({ hub, session }))),
    );
    return lists
      .flat()
      .sort((a, b) => b.session.modified - a.session.modified)
      .map(({ hub, session }) => ({ hub, sessionId: session.id, cwd: session.cwd, agent: session.agent, file: session.path }));
  }

  /** The session being loaded now (for the log of a stall). */
  current: PrefetchTarget | undefined;

  /** One session: a failure is its own (logged; a file gone is told), the pass goes on with the others. */
  private async loadOne(target: PrefetchTarget, as: "tab" | "listed"): Promise<void> {
    this.current = target;
    try {
      await (as === "tab" ? this.load(target) : this.copy(target));
    } catch (error) {
      this.client.log.warn("prefetch_failed", { hub: target.hub, agent: target.agent, file: target.file, error: error instanceof Error ? error.message : String(error) });
      if (error instanceof RequestError && error.code === "not_found" && target.agent === undefined) {
        this.gone(target);
      } else {
        // another failure: the next pass tries again
      }
    } finally {
      this.current = undefined;
    }
  }

  /** A session of a hub's list: its journal copied whole into the store (what it lacks read), nothing kept in memory. */
  private async copy(target: PrefetchTarget): Promise<void> {
    if (this.stopped || !this.client.connections.has(target.hub) || this.client.hubs.get(target.hub)?.state !== "online") {
      return; // gone, or not reachable now
    } else if (target.file !== undefined) {
      const read = await this.client.sync.fill(target.hub, target.file, { whole: true });
      this.loaded += read > 0 ? 1 : 0;
    } else {
      // a draft without a file yet: nothing stored
    }
  }

  /** A tab of the window: its model loaded whole (a running agent followed). */
  private async load(target: PrefetchTarget): Promise<void> {
    if (this.stopped || !this.client.connections.has(target.hub) || this.client.hubs.get(target.hub)?.state !== "online") {
      return; // gone, or not reachable now
    } else if (target.agent !== undefined) {
      this.loaded += 1;
      await this.client.follow(target.hub, target.agent);
      await this.client.loadAll(target.hub, target.agent);
    } else if (target.file !== undefined) {
      // read when not read yet or its journal changed (its generation and count on the hub's list), else checked once a minute
      const known = this.client.stored.get(storedKey(target.hub, target.file));
      const listed = this.client.listed.get(storedKey(target.hub, target.file));
      const copied = this.client.storedJournal(target.hub, target.file);
      const changed =
        known === undefined ||
        !known.model.complete ||
        (listed !== undefined ? listed.generation !== copied?.generation || listed.count !== copied.count : this.now() - known.checked >= PREFETCH_RECHECK_MS);
      if (changed) {
        this.loaded += 1;
        await this.client.readStored(target.hub, target.file, this.now(), { sessionId: target.sessionId, cwd: target.cwd });
      } else {
        // as it was read
      }
    } else {
      // a draft without a file yet: nothing stored
    }
  }
}
