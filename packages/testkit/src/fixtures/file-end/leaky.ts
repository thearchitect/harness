// A test file whose test leaves a timer holding its process (file-end.test.ts runs it).

import { test } from "node:test";

test("leaves an interval behind", () => {
  setInterval(() => undefined, 1000);
});
