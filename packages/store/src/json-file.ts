// A JSON file whose content is another's document (a web client's store kept by the hub: the
// client decodes it): written atomically with its last good copy kept, and one that does not parse
// set aside, its last good copy restored (or none), and told — as a document file, without its format.

import { readFileSync } from "node:fs";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { copyAtomic, jsonText, keepLastGood, setAside, writeAtomic } from "./atomic.ts";

export class JsonFile {
  readonly path: string;
  private readonly kind: string;
  private readonly report: (problem: DocumentProblem) => void;

  constructor(kind: string, path: string, report: (problem: DocumentProblem) => void) {
    this.kind = kind;
    this.path = path;
    this.report = report;
  }

  /** The value; undefined when nothing is kept. */
  read(): unknown {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      } else {
        throw new Error(`${this.path}: ${(error as Error).message}`);
      }
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      const kept = setAside(this.path);
      const backup = parsed(`${this.path}.bak`);
      if (backup.ok) {
        copyAtomic(`${this.path}.bak`, this.path);
      } else {
        // no good copy: nothing kept from now on
      }
      this.report({ kind: this.kind, path: this.path, problem: "unparsable", detail: `not JSON: ${(error as Error).message}`, restored: backup.ok ? "backup" : "initial", kept });
      return backup.ok ? backup.value : undefined;
    }
  }

  write(value: unknown): void {
    keepLastGood(this.path);
    writeAtomic(this.path, jsonText(value ?? null));
  }
}

function parsed(path: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) as unknown };
  } catch {
    return { ok: false }; // none, or broken too
  }
}
