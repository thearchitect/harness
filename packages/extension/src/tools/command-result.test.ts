// A command's block, as the model reads it wherever it is told: its head, the command that failed,
// why its statuses are the shell's alone, the log always (and the view when it filtered), the notes
// of a running task, then its lines.

import assert from "node:assert/strict";
import { test } from "node:test";
import { commandBlockText, commandSeconds } from "./command-result.ts";

test("a block: its head, what failed, the log and the view, then its lines", () => {
  assert.equal(
    commandBlockText({
      head: "failed (exit 1) · 3.0 s",
      failed: { command: "make test", status: 1 },
      log: { path: "/w/combined.log", lines: 2300 },
      view: { path: "/w/view.log", lines: 14 },
      lines: ["+00:00:02.100 FAIL a", "+00:00:02.900 FAIL b"],
    }),
    ["failed (exit 1) · 3.0 s", "failed: make test → exit 1", "log: /w/combined.log · 2300 lines · shown: /w/view.log · 14 lines", "", "+00:00:02.100 FAIL a", "+00:00:02.900 FAIL b"].join("\n"),
  );
});

test("a block without lines ends with its head; one not recorded says why; a running task's notes follow the log", () => {
  assert.equal(
    commandBlockText({ head: "done (exit 0) · 0.1 s", plain: "the shell is zsh, not bash", log: { path: "/w/combined.log", lines: 1 }, notes: ["silent for 400.0 s"], lines: [] }),
    ["done (exit 0) · 0.1 s", "statuses: the shell's exit only — the shell is zsh, not bash", "log: /w/combined.log · 1 line", "silent for 400.0 s"].join("\n"),
  );
  assert.equal(commandSeconds(2400), "2.4 s");
});
