// The slow file of the progress reporter's runs: it ends only after the fast file's process has
// ended, and, in progress.test.ts's run, after that test saw the fast file's end line (its go file).
// Its name sorts first, and the runner sorts its files: it is ahead of the fast file in the runner's
// queue, so the fast file's own results wait for it, its progress lines do not.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { gone, until } from "../../wait.ts";
import { FAST_PID, GO, MEETING } from "./where.ts";

test("the slow file's test", async () => {
  await until(() => existsSync(FAST_PID) && gone(Number(readFileSync(FAST_PID, "utf8"))), "the fast file's process ends");
  const go = GO;
  if (go !== undefined) {
    await until(() => existsSync(go), "the fast file's end line is seen (its go file)");
  } else {
    // a run by hand: the fast file's end is all it waits for
  }
  rmSync(MEETING, { recursive: true, force: true });
});
