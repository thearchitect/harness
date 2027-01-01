// Where the progress fixtures meet: a directory of their runner's (both files' processes are its
// children), the fast file's pid and the go file the real run's test makes.

import { tmpdir } from "node:os";
import { join } from "node:path";

export const MEETING = join(tmpdir(), `harness-progress-${process.ppid}`);
export const FAST_PID = join(MEETING, "fast.pid");
/** Set by progress.test.ts: the go file it makes once it saw the fast file's end. */
export const GO = process.env.HARNESS_TEST_PROGRESS_GO;
