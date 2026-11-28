// The stores of the web clients this hub serves (`hub/clients/<client>/<file>.json`): a web client
// keeps its interface settings, its window's view and its other hubs at the hub that served it, one
// store per paired device (`local` for this machine's `harness web-app` window). Only the client on
// the connection reaches its own; revoking a device removes its store.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { HarnessError } from "#protocol/errors.ts";
import type { ClientStateFile } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { settingRevision } from "#protocol/settings.ts";

/** The store of a connection without a paired device: this machine's web-app window. */
export const LOCAL_CLIENT = "local";

export class ClientStates {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = layoutOf(dataDir).clients;
  }

  private path(client: string, file: ClientStateFile): string {
    // a device's name is the user's: kept a single path segment
    return `${this.dir}/${encodeURIComponent(client)}/${file}.json`;
  }

  read(client: string, file: ClientStateFile): { value: unknown; revision: string } {
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(this.path(client, file), "utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        value = undefined; // nothing kept yet
      } else {
        throw new Error(`${this.path(client, file)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { value, revision: settingRevision(value) };
  }

  /** Writes a file (its writes are the hub's alone: one process, no lock); another revision than `ifRevision` is a conflict. */
  write(client: string, file: ClientStateFile, value: unknown, ifRevision: string | undefined): { revision: string } {
    if (ifRevision !== undefined && this.read(client, file).revision !== ifRevision) {
      throw new HarnessError("conflict", `${file} changed meanwhile: apply the change to its current content`);
    } else {
      const path = this.path(client, file);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(value ?? null, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, path);
      return { revision: settingRevision(value) };
    }
  }

  remove(client: string): void {
    rmSync(`${this.dir}/${encodeURIComponent(client)}`, { recursive: true, force: true });
  }

  /** A device renamed keeps its store. */
  rename(from: string, to: string): void {
    const source = `${this.dir}/${encodeURIComponent(from)}`;
    if (existsSync(source)) {
      renameSync(source, `${this.dir}/${encodeURIComponent(to)}`);
    } else {
      // nothing kept for it yet
    }
  }
}
