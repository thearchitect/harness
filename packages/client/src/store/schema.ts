// The client's store: whole copies of its hubs' session journals and what is derived from them, in
// one SQLite database (driver.ts). A cache, not a document: every row is its hub's journal or made
// from it, so a database of an earlier schema (or a broken one) is built anew and filled again from
// the hubs; one of a newer schema is another version's (a window of it runs beside this one): left
// as it is, this window keeps its copies in memory.
//
// SCHEMA_VERSION is raised by every change of the tables and of what is derived into them (the
// items' rows, the notices, the searchable text): windows of two versions share one file.

import type { SqlDriver } from "./driver.ts";

export const SCHEMA_VERSION = 1;

/**
 * What a checkpoint leaves of the write-ahead log at most (64 MiB): a connection's own setting, given
 * on every open. Without it the TUI's WAL stayed at 270 MB after the first fill.
 */
export const JOURNAL_SIZE_LIMIT = 67_108_864;

/** The database is of a newer schema than this version's. */
export class NewerStoreError extends Error {
  readonly version: number;

  constructor(version: number) {
    super(`the client's store is of schema ${version}, newer than this version's ${SCHEMA_VERSION}`);
    this.version = version;
  }
}

const TABLES = `
CREATE TABLE hubs(
  hub TEXT PRIMARY KEY,
  listed INTEGER                    -- when its list of sessions was last reconciled (ms)
);
CREATE TABLE sessions(
  hub TEXT NOT NULL,
  file TEXT NOT NULL,
  session_id TEXT,
  generation TEXT NOT NULL,         -- the journal's generation the rows are of ('' : none known yet)
  count INTEGER NOT NULL,           -- its count of entries as its hub last told it
  leaf_n INTEGER,                   -- its agent's leaf as last told (NULL: the file's last entry)
  summary TEXT,                     -- its hub's list item (SessionListItem), JSON
  stored_view TEXT,                 -- { state, session } of protocol/stored-view.ts at stored_view_leaf, JSON
  stored_view_leaf INTEGER,
  seen INTEGER NOT NULL,            -- when its hub last told of it (ms): a list asked before does not drop it
  PRIMARY KEY(hub, file)
);
CREATE TABLE entries(
  eid INTEGER PRIMARY KEY,          -- the searchable text's row (stable: never renumbered)
  hub TEXT NOT NULL,
  file TEXT NOT NULL,
  n INTEGER NOT NULL,               -- the entry's number: its line in the file (the header 0)
  id TEXT,                          -- NULL: a line that is no entry (blank, malformed): never drawn
  parent_id TEXT,
  parent_n INTEGER,
  depth INTEGER,                    -- NULL: waiting for its parent (what follows is derived once it comes)
  line TEXT,                        -- the line as the file holds it
  rows INTEGER,                     -- its items and their notices: the rows it takes in a transcript
  search_text TEXT,                 -- the text of its items and notices (model/item-text.ts)
  scan_after TEXT,                  -- the notices' scan after it (model/notices.ts NoticeScan), JSON
  notices TEXT,                     -- the notices its items bring, JSON
  tool_call_id TEXT,                -- a tool's result: its call
  message_ts INTEGER,               -- an answer: its message's timestamp
  UNIQUE(hub, file, n)
);
CREATE INDEX entries_id ON entries(hub, file, id, n);
CREATE INDEX entries_tool ON entries(hub, file, tool_call_id);
CREATE INDEX entries_ts ON entries(hub, file, message_ts);
CREATE INDEX entries_waiting ON entries(hub, file, n) WHERE depth IS NULL;
CREATE VIRTUAL TABLE entries_fts USING fts5(search_text, content='', contentless_delete=1, tokenize='trigram', detail=none);
`;

/**
 * The database made ready for this version: created when empty, built anew from an earlier schema
 * (what it was, in `rebuilt`), refused when newer (NewerStoreError); its log kept to JOURNAL_SIZE_LIMIT.
 */
export function prepareSchema(driver: SqlDriver): { rebuilt?: string } {
  driver.exec(`PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT}`);
  const version = driver.query<{ user_version: number }>("PRAGMA user_version")[0]?.user_version ?? 0;
  const objects = driver.query<{ type: string; name: string }>("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'view')");
  if (version === SCHEMA_VERSION) {
    return {};
  } else if (version > SCHEMA_VERSION) {
    throw new NewerStoreError(version);
  } else {
    driver.transaction(() => {
      for (const object of objects) {
        // a virtual table drops its shadow tables with it
        if (driver.query<{ name: string }>("SELECT name FROM sqlite_master WHERE name = ?", [object.name]).length > 0) {
          driver.exec(`DROP ${object.type === "view" ? "VIEW" : "TABLE"} "${object.name.replaceAll('"', '""')}"`);
        } else {
          // gone with the virtual table it belonged to
        }
      }
      driver.exec(TABLES);
      driver.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
    return objects.length > 0 ? { rebuilt: `schema ${version} → ${SCHEMA_VERSION}` } : {};
  }
}
