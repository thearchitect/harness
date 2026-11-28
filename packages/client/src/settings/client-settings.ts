// A client's interface settings: theme, rendering, fonts, keys, its own log — the client's alone,
// whatever hubs it opens. Kept in its store: the TUI's in ~/.harness/client/, the phone app's in its
// files, the web client's at the hub that served it (client_state_*). One set of keys for every
// client; a client reads those it draws.

import type { ClientStateFile } from "#protocol/hub.ts";

export type ClientFile = ClientStateFile;

/** Where a client keeps its files. `update` applies a change to the file as it is now (another window's write kept). */
export interface ClientStore {
  read(file: ClientFile): Promise<unknown>;
  update(file: ClientFile, change: (current: unknown) => unknown): Promise<unknown>;
  /** Another writer changed the file (another window of the same client); undefined where there is none. */
  watch?(file: ClientFile, listener: (value: unknown) => void): () => void;
}

/** A store in memory: a client without one of its own (tests, the gallery). */
export function memoryClientStore(initial: Partial<Record<ClientFile, unknown>> = {}): ClientStore {
  const files = new Map<ClientFile, unknown>(Object.entries(initial) as [ClientFile, unknown][]);
  return {
    read: async (file) => files.get(file),
    update: async (file, change) => {
      const next = change(files.get(file));
      files.set(file, next);
      return next;
    },
  };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export class ClientSettings {
  private readonly store: ClientStore;
  private readonly listeners = new Set<() => void>();
  values: Record<string, unknown> = {};

  constructor(store: ClientStore = memoryClientStore()) {
    this.store = store;
    this.store.watch?.("settings", (value) => {
      if (JSON.stringify(record(value)) !== JSON.stringify(this.values)) {
        this.values = record(value);
        this.emit();
      } else {
        // this client's own write, or no change
      }
    });
  }

  async load(): Promise<void> {
    this.values = record(await this.store.read("settings"));
    this.emit();
  }

  get(key: string): unknown {
    return this.values[key];
  }

  /** Sets one key (undefined removes it) on the file as it is now. */
  async set(key: string, value: unknown): Promise<void> {
    const next = await this.store.update("settings", (current) => {
      const changed = { ...record(current), [key]: value };
      if (value === undefined) {
        delete changed[key];
      } else {
        // set above
      }
      return changed;
    });
    this.values = record(next);
    this.emit();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
