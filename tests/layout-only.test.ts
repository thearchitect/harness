// Where a store's files lie changes only by its layout's steps (protocol/layouts/: applied forward
// once when the store opens, docs/extending/data.md). A call in the sources that removes, moves or
// copies files is one of those steps, or one of the few kinds of work that are no change of a
// layout — each file named here with its kind, its calls counted, and why: a new call in a named
// file needs its own reason. No one-time move or removal at start outside a step.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** What a removal, a move or a copy of files is for. */
type Kind =
  | "layout step" // a store's one-time change: its layout's step
  | "derived" // a database built anew from its sources (no document)
  | "cache" // a cache its owner keeps (its entries go with what they copy)
  | "logs" // the log's days past its retention
  | "runtime" // locks, sockets, temporary files, state of what runs; a document's own write
  | "operator" // what the operator asked for (a command, a setting, an import)
  | "system"; // the system's places (apps, services), not a store of harness's

/** By file: its kind, the number of its calls, why. */
const ALLOWED: Record<string, { kind: Kind; calls: number; why: string }> = {
  "packages/store/src/home.ts": { kind: "layout step", calls: 7, why: "the hub's step 2: the old browser's profile moved, the names' file removed, other profiles moved aside; step 4: the browser host's one log file moved into its day's; step 5: the commands' old log folders in the sessions' workspaces removed" },
  "packages/store/src/magic-context-copy.ts": { kind: "layout step", calls: 4, why: "the hub's step 3: magic-context's earlier data copied beside its place, renamed in whole" },
  "packages/store/src/client-layout.ts": { kind: "layout step", calls: 1, why: "the client's step 1: the transcripts' copies of earlier versions removed" },
  "packages/app/src/layout.ts": { kind: "layout step", calls: 2, why: "the app's step 1: the transcripts' copies of earlier versions removed; its record written beside and moved in place" },
  "packages/app/src/layout.web.ts": { kind: "layout step", calls: 1, why: "the web's step 1: IndexedDB harness-transcripts removed" },

  "packages/tui/src/sql-node.ts": { kind: "derived", calls: 1, why: "the TUI's store built anew when it does not open" },
  "packages/app/src/sql.ts": { kind: "derived", calls: 1, why: "the app's store built anew when it does not open" },
  "packages/app/src/sql-worker.ts": { kind: "derived", calls: 1, why: "a browser's store built anew when it does not open" },
  "packages/hub/src/journal-index.ts": { kind: "derived", calls: 1, why: "the hub's index of journals built anew" },
  "packages/store/src/command-output.ts": { kind: "derived", calls: 1, why: "a session's store of output that does not open set aside (with its -wal and -shm) and made anew" },

  "packages/tui/src/file-copies.ts": { kind: "cache", calls: 1, why: "the copies of a session's shown files, gone with the session's copy" },
  "packages/tui/src/image-cache.ts": { kind: "cache", calls: 1, why: "the transcript's images as PNG, those unused for long removed at the images' thread's start" },
  "packages/extension/src/core/instruction-sets.ts": { kind: "cache", calls: 4, why: "skills laid out by their content's hash: one made beside and renamed in, those unused for long removed" },

  "packages/hub/src/log-files.ts": { kind: "logs", calls: 1, why: "days past log.retentionDays" },
  "packages/hub/src/log-retention.ts": { kind: "logs", calls: 2, why: "agents' stderr and update's logs past log.retentionDays, the sessions' stores of output past commands.logRetentionDays or gone with their session" },
  "packages/app/src/browser.web.ts": { kind: "logs", calls: 1, why: "a browser's log records past their retention" },

  "packages/store/src/atomic.ts": { kind: "runtime", calls: 7, why: "atomic writes: a temporary file renamed over its target, a broken file set aside, its last good copy" },
  "packages/store/src/document-file.ts": { kind: "runtime", calls: 1, why: "a document removed by its owner" },
  "packages/store/src/pieces.ts": { kind: "runtime", calls: 1, why: "a file made in pieces renamed into place whole" },
  "packages/store/src/lock.ts": { kind: "runtime", calls: 3, why: "locks released, a dead process's taken over" },
  "packages/store/src/pi-files.ts": { kind: "runtime", calls: 2, why: "pi's lock of a process that is gone" },
  "packages/hub/src/lockfile.ts": { kind: "runtime", calls: 4, why: "the hub's lock: written beside, a stale one set aside" },
  "packages/hub/src/endpoints/unix.ts": { kind: "runtime", calls: 1, why: "the hub's socket of a process that is gone" },
  "packages/hub/src/browser-proxy-main.ts": { kind: "runtime", calls: 2, why: "the browser proxy's socket" },
  "packages/extension/src/claude/bridge.ts": { kind: "runtime", calls: 1, why: "the Claude bridge's socket" },
  "packages/extension/src/browser/relay.ts": { kind: "runtime", calls: 2, why: "the browser relay's socket" },
  "packages/extension/src/browser/holder.ts": { kind: "runtime", calls: 7, why: "the browser holder's state, its sockets and files of a holder that ended" },
  "packages/extension/src/browser/profile-policy.ts": { kind: "runtime", calls: 1, why: "the marker of an imported profile, taken once its policy is laid over" },
  "packages/hub/src/hub.ts": { kind: "runtime", calls: 4, why: "the idle marker; the prompt editor's file once it closes" },
  "packages/hub/src/attachments.ts": { kind: "runtime", calls: 2, why: "a session's attachments, gone with it" },
  "packages/hub/src/client-states.ts": { kind: "runtime", calls: 2, why: "a device's directory removed or renamed with it" },
  "packages/hub/src/macos-signing.ts": { kind: "runtime", calls: 4, why: "a signing identity whose making failed, and its scratch" },
  "packages/store/src/secrets.ts": { kind: "runtime", calls: 2, why: "cage's plaintext copies, once encrypted" },
  "packages/app/src/browser.ts": { kind: "runtime", calls: 3, why: "the app's documents written beside and moved in; a shared file written over; its log days past retention" },
  "packages/cli/src/main.ts": { kind: "runtime", calls: 1, why: "harness app's temporary browser profile" },

  "packages/cli/src/doctor.ts": { kind: "operator", calls: 2, why: "harness doctor --fix: stale locks, plaintext copies" },
  "packages/cli/src/hub-service.ts": { kind: "operator", calls: 1, why: "harness hub service remove" },
  "packages/hub/src/browser-import.ts": { kind: "operator", calls: 3, why: "the system browser's profile imported: copied beside, renamed in whole" },
  "packages/tui/src/file-desk.ts": { kind: "operator", calls: 1, why: "a file saved to the operator's machine" },

  "packages/hub/src/apps.ts": { kind: "system", calls: 7, why: "harness among the system's apps in ~/Applications, made beside and swapped in" },
};

/** node:fs's removals, moves and copies, expo-file-system's deletion, IndexedDB's. */
const CALLS = /\b(rmSync|rmdirSync|unlinkSync|renameSync|cpSync|copyFileSync|deleteDatabaseSync)\(|\bawait (rm|rmdir|unlink|rename|cp|copyFile)\(|\bindexedDB\.deleteDatabase\(|\.unlink\(|\.delete\(\)/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sources(path);
    } else {
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    }
  });
}

test("files are removed, moved or copied only by a layout's step or by work that is no change of a layout, each named", () => {
  // the tests' own kit and the bench; the model's tools act on the operator's files
  const found = Object.fromEntries(
    sources(join(ROOT, "packages"))
      .map((path) => relative(ROOT, path))
      .filter((path) => !path.startsWith("packages/testkit/") && !path.startsWith("packages/bench/") && !path.startsWith("packages/extension/src/tools/"))
      .map((path) => [path, readFileSync(join(ROOT, path), "utf8").match(CALLS)?.length ?? 0] as const)
      .filter(([, calls]) => calls > 0),
  );
  assert.deepEqual(
    Object.entries(found).filter(([path, calls]) => ALLOWED[path]?.calls !== calls),
    [],
    "a removal, move or copy of files at start is a layout's step (protocol/layouts/); other work is named here with its kind and why",
  );
  assert.deepEqual(
    Object.keys(ALLOWED).filter((path) => found[path] === undefined),
    [],
    "a file named here makes none of these calls any more",
  );
  assert.deepEqual(
    Object.entries(ALLOWED)
      .filter(([, allowed]) => allowed.kind === "layout step")
      .map(([path]) => path)
      .sort(),
    ["packages/app/src/layout.ts", "packages/app/src/layout.web.ts", "packages/store/src/client-layout.ts", "packages/store/src/home.ts", "packages/store/src/magic-context-copy.ts"],
    "a layout's steps live with its store's runner",
  );
});
