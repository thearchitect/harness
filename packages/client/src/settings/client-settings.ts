// A client's interface settings: theme, rendering, fonts, keys, its own log — the client's alone,
// whatever hubs it opens. Kept in its store: the TUI's in ~/.harness/client/, the phone app's in its
// files, the web client's at the hub that served it (client_state_*). One set of keys for every
// client; a client reads those it draws. Every file of a store is a document (client-documents.ts):
// a store keeps it as it is, its readers decode it.

import type { DocumentProblem } from "#protocol/documents/document.ts";
import type { ClientStateFile } from "#protocol/hub.ts";
import { loadClientFile, readClientFile, updateClientFile } from "./client-documents.ts";

export type ClientFile = ClientStateFile;

/** Where a client keeps its files. `update` applies a change to the file as it is now (another window's write kept). */
export interface ClientStore {
  read(file: ClientFile): Promise<unknown>;
  update(file: ClientFile, change: (current: unknown) => unknown): Promise<unknown>;
  /** Another writer changed the file (another window of the same client); undefined where there is none. */
  watch?(file: ClientFile, listener: (value: unknown) => void): () => void;
  /** Where a problem of its files goes: the window that uses the store sets it (its notifications). */
  problem?: (problem: DocumentProblem) => void;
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

export class ClientSettings {
  private readonly store: ClientStore;
  private readonly listeners = new Set<() => void>();
  values: Record<string, unknown> = {};

  constructor(store: ClientStore = memoryClientStore()) {
    this.store = store;
    this.store.watch?.("settings", (raw) => {
      const value = readClientFile(this.store, "settings", raw);
      if (JSON.stringify(value) !== JSON.stringify(this.values)) {
        this.values = value;
        this.emit();
      } else {
        // this client's own write, or no change
      }
    });
  }

  async load(): Promise<void> {
    this.values = await loadClientFile(this.store, "settings");
    this.emit();
  }

  get(key: string): unknown {
    return this.values[key];
  }

  /** Sets one key (undefined removes it) on the file as it is now. */
  async set(key: string, value: unknown): Promise<void> {
    await this.setMany({ [key]: value });
  }

  /** Sets several keys at once (undefined removes one), one write of the file as it is now. */
  async setMany(entries: Record<string, unknown>): Promise<void> {
    this.values = await updateClientFile(this.store, "settings", (current) => {
      const changed = { ...current };
      for (const [key, value] of Object.entries(entries)) {
        if (value === undefined) {
          delete changed[key];
        } else {
          changed[key] = value;
        }
      }
      return changed;
    });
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
