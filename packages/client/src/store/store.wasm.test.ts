// The store's queries on the web's engine: sqlite-wasm (its Node build, in memory) through the oo1
// driver the page's Worker uses.

import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { storeSuite } from "#testkit/store-suite.ts";
import { oo1Driver, type Oo1Database } from "./sql-oo1.ts";

const sqlite3 = await sqlite3InitModule();

storeSuite("sqlite-wasm", async () => oo1Driver(new sqlite3.oo1.DB(":memory:", "c") as unknown as Oo1Database));
