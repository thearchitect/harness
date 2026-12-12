// A document of harness in its file (protocol/documents): read through its declaration, written
// atomically and durably (atomic.ts), its last good copy kept beside it (`<name>.bak`). An earlier
// format is migrated when read and written back in the current one, the earlier file kept
// (`<name>.v<N>.bak`) — unless the file is shared (a project's, a system's: migrated in memory only).
// A newer format is read-only to this version. A file that does not decode is set aside
// (`<name>.corrupt-<time>`), its last good copy restored or its initial state taken, and the
// problem reported; never silently reset. A cache (`cache: true`, a copy of what is kept elsewhere)
// keeps no copies: one in another format or that does not decode is removed, its initial state taken.

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { Static, TSchema } from "typebox";
import { decode, encode, type DocumentDef, type DocumentProblem } from "#protocol/documents/document.ts";
import { copyAtomic, jsonText, keepLastGood, setAside, writeAtomic } from "./atomic.ts";
import { withFileLock } from "./lock.ts";

export type DocumentFileOptions = {
  /** Where the operator is told of a problem (the hub's status, a window's notification, an agent's session). */
  report: (problem: DocumentProblem) => void;
  /** A file harness does not own alone (a project's in git, a system's): migrated in memory, never written back or set aside. */
  shared?: boolean;
  /** A copy of what is kept elsewhere: no last good copy, nothing set aside or told; what is not current is removed. */
  cache?: boolean;
  mode?: number;
};

/** A write to a document of a newer format than this harness's. */
export class DocumentReadOnly extends Error {}

export class DocumentFile<S extends TSchema> {
  readonly def: DocumentDef<S>;
  readonly path: string;
  private readonly options: DocumentFileOptions;
  /** Why the file is read-only (a newer format), once found. */
  private readOnly: string | undefined;

  constructor(def: DocumentDef<S>, path: string, options: DocumentFileOptions) {
    this.def = def;
    this.path = path;
    this.options = options;
  }

  /** The document as it is now: its initial state when there is no file yet. */
  read(): Static<S> {
    return this.options.cache === true ? this.readCache() : this.readOwn();
  }

  /** A cache as it is: its initial state when it is not there, or not in the current format (removed then). */
  private readCache(): Static<S> {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return this.def.initial();
      } else {
        rmSync(this.path, { force: true }); // unreadable or not JSON: what it copies is elsewhere
        return this.def.initial();
      }
    }
    const decoded = decode(this.def, raw);
    if (decoded.ok && decoded.from === this.def.version) {
      return decoded.value;
    } else {
      rmSync(this.path, { force: true }); // another format, or broken: read anew from where it is kept
      return this.def.initial();
    }
  }

  private readOwn(): Static<S> {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return this.def.initial();
      } else {
        throw new Error(`${this.path}: ${(error as Error).message}`);
      }
    }

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      return this.recover("unparsable", `not JSON: ${(error as Error).message}`);
    }

    const decoded = decode(this.def, raw);
    if (!decoded.ok && decoded.problem === "newer") {
      if (this.readOnly === undefined) {
        this.readOnly = decoded.detail;
        this.options.report({ kind: this.def.kind, path: this.path, problem: "newer", detail: decoded.detail });
      } else {
        // told already
      }
      return this.def.initial();
    } else if (!decoded.ok) {
      return this.recover("invalid", decoded.detail);
    } else if (decoded.from < this.def.version && this.options.shared !== true) {
      // an earlier format: kept as it was, written in the current one
      copyAtomic(this.path, `${this.path}.v${decoded.from}.bak`);
      writeAtomic(this.path, jsonText(encode(this.def, decoded.value)), this.options.mode);
      return decoded.value;
    } else {
      return decoded.value;
    }
  }

  /** Writes the document: its last good copy kept as `.bak`. */
  write(value: Static<S>): void {
    if (this.readOnly !== undefined) {
      throw new DocumentReadOnly(`${this.path}: ${this.readOnly}`);
    } else if (this.options.shared === true) {
      throw new Error(`${this.path}: a shared file is not written by harness`);
    } else {
      const text = jsonText(encode(this.def, value));
      if (this.options.cache !== true) {
        keepLastGood(this.path);
      } else {
        // a cache keeps no copy: what it copies is elsewhere
      }
      writeAtomic(this.path, text, this.options.mode);
    }
  }

  /** Removes the file (a cache found stale). */
  remove(): void {
    rmSync(this.path, { force: true });
  }

  /** Reads, changes and writes the document as one step under its lock (several processes write it). */
  update(change: (current: Static<S>) => Static<S>): Static<S> {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    return withFileLock(`${this.path}.lock`, () => {
      const next = change(this.read());
      this.write(next);
      return next;
    });
  }

  /** A file that does not decode: set aside, its last good copy restored or its initial state taken, and told. */
  private recover(problem: "unparsable" | "invalid", detail: string): Static<S> {
    if (this.options.shared === true) {
      // not harness's to set aside: whoever writes it fixes it
      throw new Error(`${this.path}: ${detail}`);
    } else {
      const kept = setAside(this.path);
      const backup = this.fromBackup();
      if (backup !== undefined) {
        writeAtomic(this.path, jsonText(encode(this.def, backup)), this.options.mode);
        this.options.report({ kind: this.def.kind, path: this.path, problem, detail, restored: "backup", kept });
        return backup;
      } else {
        const initial = this.def.initial();
        writeAtomic(this.path, jsonText(encode(this.def, initial)), this.options.mode);
        this.options.report({ kind: this.def.kind, path: this.path, problem, detail, restored: "initial", kept });
        return initial;
      }
    }
  }

  /** The last good copy, if there is one that decodes. */
  private fromBackup(): Static<S> | undefined {
    try {
      const decoded = decode(this.def, JSON.parse(readFileSync(`${this.path}.bak`, "utf8")));
      return decoded.ok ? decoded.value : undefined;
    } catch {
      return undefined; // none, or no better
    }
  }
}
