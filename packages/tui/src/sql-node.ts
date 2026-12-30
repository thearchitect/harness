// The TUI's store (client/store): one SQLite database through node:sqlite, `~/.harness/client/
// sessions.db`, shared by every window of the machine (WAL; a writer waits its turn), opened on the
// window's store thread (store-worker.ts). A cache of the hubs' journals: a file that does not open
// is built anew, one of a newer schema is left to the version that wrote it (this window keeps its
// copies in memory). The copies of transcripts of earlier versions (`client/cache/`) go.

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { layoutOf } from "#protocol/layout.ts";
import { transactionOf, type SqlDriver, type SqlValue } from "#client/store/driver.ts";
import { NewerStoreError } from "#client/store/schema.ts";
import { SqlStore, type StoreNote } from "#client/store/store.ts";

/** A driver over one database file (`:memory:`: none), its statements prepared once. */
export function nodeSqlDriver(path: string): SqlDriver {
  const db = new DatabaseSync(path, { timeout: 5000 });
  if (path !== ":memory:") {
    try {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
    } catch (error) {
      db.close(); // not a database: its file let go
      throw error;
    }
  } else {
    // nothing kept: nothing to share
  }
  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  const statement = (sql: string): ReturnType<DatabaseSync["prepare"]> => {
    const known = statements.get(sql);
    if (known !== undefined) {
      return known;
    } else {
      const made = db.prepare(sql);
      statements.set(sql, made);
      return made;
    }
  };
  const exec = (sql: string): void => db.exec(sql);
  return {
    exec,
    // a statement that returns no rows runs and answers none
    query: <T>(sql: string, params: readonly SqlValue[] = []): T[] => statement(sql).all(...params) as T[],
    transaction: <T>(fn: () => T): T => transactionOf(exec, fn),
    close: () => db.close(),
  };
}

/**
 * The TUI's store in `home`: its database opened (a broken one built anew, a newer one left: in
 * memory instead), the copies of earlier versions removed. On the store's thread (store-worker.ts).
 */
export function openStoreFile(home: string): { store: SqlStore; notes: StoreNote[] } {
  const layout = layoutOf(home);
  const notes: StoreNote[] = [];
  mkdirSync(layout.client, { recursive: true, mode: 0o700 });
  const cache = `${layout.client}/cache`;
  if (existsSync(cache)) {
    rmSync(cache, { recursive: true, force: true });
    notes.push({ event: "client_cache_removed", fields: { path: cache } });
  } else {
    // none left by an earlier version
  }
  const open = (): SqlStore => {
    const driver = nodeSqlDriver(layout.sessionsDb);
    let store: SqlStore;
    try {
      store = new SqlStore(driver);
    } catch (error) {
      driver.close(); // not this version's to use: let go before it is built anew or left
      throw error;
    }
    if (store.rebuilt !== undefined) {
      notes.push({ event: "client_store_rebuilt", fields: { path: layout.sessionsDb, reason: store.rebuilt } });
    } else {
      // as this version left it
    }
    return store;
  };
  try {
    return { store: open(), notes };
  } catch (error) {
    if (error instanceof NewerStoreError) {
      notes.push({ event: "client_store_memory", fields: { path: layout.sessionsDb, reason: error.message } });
      return { store: new SqlStore(nodeSqlDriver(":memory:")), notes };
    } else {
      // it does not open as a database: built anew, the hubs fill it again
      for (const file of [layout.sessionsDb, `${layout.sessionsDb}-wal`, `${layout.sessionsDb}-shm`]) {
        rmSync(file, { force: true });
      }
      notes.push({ event: "client_store_rebuilt", fields: { path: layout.sessionsDb, reason: `broken: ${error instanceof Error ? error.message : String(error)}` } });
      return { store: open(), notes };
    }
  }
}
