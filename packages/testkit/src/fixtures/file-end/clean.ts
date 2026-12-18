// A test file that leaves nothing behind: its timers fired, cleared or unref'd (file-end.test.ts runs it).

import { test } from "node:test";

test("its timers fire, are cleared or hold nothing", async () => {
  await new Promise((resolve) => setTimeout(resolve, 1));
  clearInterval(setInterval(() => undefined, 1000));
  setInterval(() => undefined, 1000).unref();
});
