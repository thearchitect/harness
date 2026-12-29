// The web's store, in its own Worker (sql.web.ts starts it): sqlite-wasm on OPFS (the opfs-sahpool
// VFS: one tab of an origin holds it; another one, or a browser without OPFS, keeps its copies in
// memory), the same SqlStore as the TUI's, served to the page (client/store/worker-store.ts). Built
// by esbuild into the web build beside sqlite3.wasm (nix/app.nix), not by Metro.

import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { oo1Driver, type Oo1Database } from "#client/store/sql-oo1.ts";
import { NewerStoreError } from "#client/store/schema.ts";
import { SqlStore, type StoreNote } from "#client/store/store.ts";
import { serveStore, type StorePort } from "#client/store/worker-store.ts";

/** The Worker's own global: what it sends to its page and hears from it. */
const scope = globalThis as unknown as {
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

const port: StorePort = {
  post: (message, transfer) => scope.postMessage(message, transfer ?? []),
  listen: (listener) => scope.addEventListener("message", (event) => listener(event.data)),
};

/** What opening did, to the page's log. */
function note(event: string, fields: Record<string, unknown>): void {
  scope.postMessage({ note: { event, fields } satisfies StoreNote }, []);
}

const DATABASE = "/sessions.db";

async function open(): Promise<SqlStore> {
  const sqlite3 = await sqlite3InitModule();
  const memory = (reason: string): SqlStore => {
    note("client_store_memory", { reason });
    return new SqlStore(oo1Driver(new sqlite3.oo1.DB(":memory:", "c") as unknown as Oo1Database));
  };
  let pool: Awaited<ReturnType<typeof sqlite3.installOpfsSAHPoolVfs>>;
  try {
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: "harness" });
  } catch (error) {
    return memory(`no OPFS here: ${error instanceof Error ? error.message : String(error)}`);
  }
  const opened = (): SqlStore => {
    const store = new SqlStore(oo1Driver(new pool.OpfsSAHPoolDb(DATABASE) as unknown as Oo1Database));
    if (store.rebuilt !== undefined) {
      note("client_store_rebuilt", { path: DATABASE, reason: store.rebuilt });
    } else {
      // as this version left it
    }
    return store;
  };
  try {
    return opened();
  } catch (error) {
    if (error instanceof NewerStoreError) {
      return memory(error.message);
    } else {
      // it does not open as a database: built anew, the hubs fill it again
      pool.unlink(DATABASE);
      note("client_store_rebuilt", { path: DATABASE, reason: `broken: ${error instanceof Error ? error.message : String(error)}` });
      return opened();
    }
  }
}

serveStore(port, open());
