// The client's store speaks SQL to one SQLite database through this: the same synchronous calls on
// every engine — node:sqlite (the TUI), sqlite-wasm inside the page's Worker (the web), expo-sqlite's
// synchronous API (the app). The schema, the ingest and the queries are written once over it
// (store.ts); the web reaches them from the page through its Worker (worker-store.ts).

/** A value SQLite takes or gives. */
export type SqlValue = null | number | bigint | string | Uint8Array;

export interface SqlDriver {
  /** Statements without parameters (the schema, pragmas). */
  exec(sql: string): void;
  /** One statement with its parameters; a select's rows by their columns' names ([] for any other). */
  query<T>(sql: string, params?: readonly SqlValue[]): T[];
  /** `fn` inside one transaction (BEGIN IMMEDIATE … COMMIT); a throw rolls it back and goes on. */
  transaction<T>(fn: () => T): T;
  close(): void;
}

/** A transaction over `exec`, the same for every driver. */
export function transactionOf<T>(exec: (sql: string) => void, fn: () => T): T {
  exec("BEGIN IMMEDIATE");
  let result: T;
  try {
    result = fn();
  } catch (error) {
    exec("ROLLBACK");
    throw error;
  }
  exec("COMMIT");
  return result;
}
