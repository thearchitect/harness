// The phone app's store of its hubs' journals: expo-sqlite's synchronous API (its SQLite has FTS5),
// the same SqlStore as the TUI's, in the app's database `sessions.db`. A cache: one that does not
// open is built anew, one of a newer schema is left (the copies kept in memory). The copies of
// transcripts of earlier versions (`Paths.cache/transcripts`) go.

import { deleteDatabaseSync, openDatabaseSync, type SQLiteBindValue, type SQLiteDatabase } from "expo-sqlite";
import { Directory, Paths } from "expo-file-system";
import { transactionOf, type SqlDriver, type SqlValue } from "#client/store/driver.ts";
import { NewerStoreError } from "#client/store/schema.ts";
import { SqlStore, type SessionStore, type StoreNote } from "#client/store/store.ts";

const DATABASE = "sessions.db";

export type OpenedStore = { store: SessionStore; onNote(listener: (note: StoreNote) => void): void };

let opened: OpenedStore | undefined;

export function sessionStore(): OpenedStore {
  opened ??= open();
  return opened;
}

function driverOf(db: SQLiteDatabase): SqlDriver {
  const exec = (sql: string): void => db.execSync(sql);
  return {
    exec,
    query: <T>(sql: string, params: readonly SqlValue[] = []): T[] => db.getAllSync<T>(sql, params as SQLiteBindValue[]),
    transaction: <T>(fn: () => T): T => transactionOf(exec, fn),
    close: () => db.closeSync(),
  };
}

function open(): OpenedStore {
  const notes: StoreNote[] = [];
  const old = new Directory(Paths.cache, "transcripts");
  if (old.exists) {
    old.delete();
    notes.push({ event: "client_cache_removed", fields: { path: old.uri } });
  } else {
    // none left by an earlier version
  }
  const opening = (): SqlStore => {
    const store = new SqlStore(driverOf(openDatabaseSync(DATABASE)));
    if (store.rebuilt !== undefined) {
      notes.push({ event: "client_store_rebuilt", fields: { path: DATABASE, reason: store.rebuilt } });
    } else {
      // as this version left it
    }
    return store;
  };
  let store: SqlStore;
  try {
    store = opening();
  } catch (error) {
    if (error instanceof NewerStoreError) {
      notes.push({ event: "client_store_memory", fields: { path: DATABASE, reason: error.message } });
      store = new SqlStore(driverOf(openDatabaseSync(":memory:")));
    } else {
      // it does not open as a database: built anew, the hubs fill it again
      deleteDatabaseSync(DATABASE);
      notes.push({ event: "client_store_rebuilt", fields: { path: DATABASE, reason: `broken: ${error instanceof Error ? error.message : String(error)}` } });
      store = opening();
    }
  }
  return {
    store,
    onNote: (listener) => {
      for (const note of notes) {
        listener(note);
      }
    },
  };
}
