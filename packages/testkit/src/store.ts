// A client's store for the tests: the TUI's (node:sqlite) in memory, nothing kept.

import { SqlStore } from "#client/store/store.ts";
import { nodeSqlDriver } from "#tui/sql-node.ts";

export function memoryStore(): SqlStore {
  return new SqlStore(nodeSqlDriver(":memory:"));
}
