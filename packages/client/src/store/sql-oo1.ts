// The store's driver over sqlite-wasm's oo1 API (@sqlite.org/sqlite-wasm): the web's database in its
// Worker (on OPFS, or in memory), and the same queries under Node in the tests. Its database is named
// by the shape the store uses, so the client imports nothing of the library.

import { transactionOf, type SqlDriver, type SqlValue } from "./driver.ts";

/** What the store uses of an `oo1.DB`. */
export type Oo1Database = {
  exec(options: { sql: string; bind?: readonly SqlValue[]; rowMode: "object"; returnValue: "resultRows" }): Record<string, unknown>[];
  exec(sql: string): unknown;
  close(): void;
};

export function oo1Driver(db: Oo1Database): SqlDriver {
  const exec = (sql: string): void => {
    db.exec(sql);
  };
  return {
    exec,
    query: <T>(sql: string, params?: readonly SqlValue[]): T[] => db.exec({ sql, ...(params !== undefined && params.length > 0 ? { bind: params } : {}), rowMode: "object", returnValue: "resultRows" }) as T[],
    transaction: <T>(fn: () => T): T => transactionOf(exec, fn),
    close: () => db.close(),
  };
}
