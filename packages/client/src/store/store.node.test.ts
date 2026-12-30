// The store on the TUI's engine (node:sqlite): the shared cases in memory, and its file — shared by
// the machine's windows, built anew when broken, left to a newer version, the copies of earlier
// versions removed.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { conversation, linesOf, storeSuite } from "#testkit/store-suite.ts";
import { nodeSqlDriver, openStoreFile } from "#tui/sql-node.ts";
import { SCHEMA_VERSION } from "./schema.ts";

storeSuite("node:sqlite", async () => nodeSqlDriver(":memory:"));

test("the TUI's file: two windows share it; the copies of an earlier version go; a broken file is built anew; a newer one is left, this window in memory", () => {
  const home = mkdtempSync(join(tmpdir(), "harness-store-"));
  const layout = layoutOf(home);
  mkdirSync(join(layout.client, "cache", "local"), { recursive: true });
  writeFileSync(join(layout.client, "cache", "local", "s.json"), "{}");

  const first = openStoreFile(home);
  assert.deepEqual(first.notes.map((note) => note.event), ["client_cache_removed"]);
  assert.equal(existsSync(join(layout.client, "cache")), false);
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
