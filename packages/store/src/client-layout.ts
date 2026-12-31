// A TUI's client store (~/.harness/client): its layout's steps (protocol/layouts/client.ts) applied
// under its lock, its number in client/layout.json (a `store-layout` document; layouts.ts
// migrateStore). Every opening of the home runs it, before anything reads the client's store.

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { STORE_LAYOUT } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { CLIENT_LAYOUT } from "#protocol/layouts/client.ts";
import type { LayoutNote } from "#protocol/layouts/sequence.ts";
import { migrateStore } from "./layouts.ts";

export type MigrateClient = {
  report: (problem: DocumentProblem) => void;
  /** Each step applied, for the client's log. */
  note: (note: LayoutNote) => void;
};

/** Brings the home's client store to this harness's layout; LayoutTooNew for one of a newer layout. */
export function migrateClient(home: string, options: MigrateClient): void {
  const layout = layoutOf(home);
  mkdirSync(layout.client, { recursive: true, mode: 0o700 });
  mkdirSync(layout.run, { recursive: true, mode: 0o700 });
  migrateStore({
    layout: CLIENT_LAYOUT,
    path: layout.client,
    record: { def: STORE_LAYOUT, file: layout.clientLayout },
    lock: join(layout.run, "client-layout.lock"),
    steps: {
      "transcripts-cache-removed": () => {
        const cache = join(layout.client, "cache");
        if (existsSync(cache)) {
          rmSync(cache, { recursive: true, force: true });
          return { removed: cache };
        } else {
          return undefined; // none left by an earlier version
        }
      },
    },
    report: options.report,
    note: options.note,
  });
}
