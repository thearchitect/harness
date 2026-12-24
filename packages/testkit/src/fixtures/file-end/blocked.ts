// A test file whose test leaves an open of a pipe no one reads: a request of the loop's workers,
// blocked in the system, holds its process (file-end.test.ts runs it). Ending the process the usual
// way waits for that worker, for good.

import { execFileSync } from "node:child_process";
import { open } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("leaves an open of a pipe behind", () => {
  const pipe = join(mkdtempSync(join(tmpdir(), "file-end-blocked-")), "pipe");
  execFileSync("mkfifo", [pipe]);
  void open(pipe, "w");
});
