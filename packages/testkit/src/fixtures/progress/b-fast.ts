// The fast file of the progress reporter's runs (progress.test.ts, a run of nix/check.sh over both):
// it leaves its pid where the slow file waits for its process to end.

import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { FAST_PID, MEETING } from "./where.ts";

test("the fast file's test", () => {
  mkdirSync(MEETING, { recursive: true });
  writeFileSync(FAST_PID, String(process.pid));
});
