// The store on the TUI's engine (node:sqlite): the shared cases in memory, and its file — shared by
// the machine's windows, built anew when broken, left to a newer version.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { conversation, linesOf, storeSuite } from "#testkit/store-suite.ts";
import { nodeSqlDriver, openStoreFile } from "#tui/sql-node.ts";
import { SCHEMA_VERSION } from "./schema.ts";

storeSuite("node:sqlite", async () => nodeSqlDriver(":memory:"));

test("the TUI's file: two windows share it; a broken file is built anew; a newer one is left, this window in memory", () => {
  const home = mkdtempSync(join(tmpdir(), "harness-store-"));
  const layout = layoutOf(home);

  const first = openStoreFile(home);
  assert.deepEqual(first.notes, []);
  const second = openStoreFile(home);
  first.store.ingest("h", "/f", { generation: "g", count: 2, lines: linesOf(conversation(2)) });
  assert.deepEqual([...(second.store.branch("h", "/f", undefined)?.numbers ?? [])], [1, 2], "the other window sees it");
  first.store.close();
  second.store.close();

  writeFileSync(layout.sessionsDb, "not a database at all, not at all");
  for (const file of [`${layout.sessionsDb}-wal`, `${layout.sessionsDb}-shm`]) {
    writeFileSync(file, "");
  }
  const rebuilt = openStoreFile(home);
  assert.deepEqual(rebuilt.notes.map((note) => note.event), ["client_store_rebuilt"]);
  assert.deepEqual(rebuilt.store.files("h"), []);
  rebuilt.store.close();

  const newer = nodeSqlDriver(layout.sessionsDb);
  newer.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  newer.close();
  const memory = openStoreFile(home);
  assert.deepEqual(memory.notes.map((note) => note.event), ["client_store_memory"]);
  memory.store.ingest("h", "/f", { generation: "g", count: 1, lines: linesOf(conversation(1)) });
  memory.store.close();
  const left = nodeSqlDriver(layout.sessionsDb);
  assert.equal(left.query<{ user_version: number }>("PRAGMA user_version")[0]?.user_version, SCHEMA_VERSION + 1, "the newer file as it was");
  left.close();
});
