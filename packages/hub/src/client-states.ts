// The stores of the web clients this hub serves (`hub/clients/<client>/<file>.json`): a web client
// keeps its interface settings, its window's view and its other hubs at the hub that served it, one
// store per paired device (`local` for this machine's `harness app` window). Only the client on
// the connection reaches its own; revoking a device removes its store. Each file is the client's
// document (it decodes it: protocol/documents); the hub keeps it whole, with its last good copy.

import { existsSync, renameSync, rmSync } from "node:fs";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { HarnessError } from "#protocol/errors.ts";
import type { ClientStateFile } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { settingRevision } from "#protocol/settings.ts";
import { JsonFile } from "#store/json-file.ts";

/** The store of a connection without a paired device: this machine's `harness app` window. */
export const LOCAL_CLIENT = "local";

export class ClientStates {
  private readonly dir: string;
  private readonly report: (problem: DocumentProblem) => void;

  constructor(dataDir: string, report: (problem: DocumentProblem) => void) {
    this.dir = layoutOf(dataDir).clients;
    this.report = report;
  }

  private file(client: string, file: ClientStateFile): JsonFile {
    // a device's name is the user's: kept a single path segment
    return new JsonFile(`client ${file}`, `${this.dir}/${encodeURIComponent(client)}/${file}.json`, this.report);
  }

  read(client: string, file: ClientStateFile): { value: unknown; revision: string } {
    const value = this.file(client, file).read();
    return { value, revision: settingRevision(value) };
  }

  /** Writes a file (its writes are the hub's alone: one process, no lock); another revision than `ifRevision` is a conflict. */
  write(client: string, file: ClientStateFile, value: unknown, ifRevision: string | undefined): { revision: string } {
    if (ifRevision !== undefined && this.read(client, file).revision !== ifRevision) {
      throw new HarnessError("conflict", `${file} changed meanwhile: apply the change to its current content`);
    } else {
      this.file(client, file).write(value);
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
