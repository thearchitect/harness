// Where the TUI keeps its own (client-settings.ts): this machine's ~/.harness/client/ — the interface
// settings, the window's view and the other hubs, shared by every TUI window of the machine. Writes
// go under the file's lock on the file as it is then; another window's write reaches this one.

import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { ClientFile, ClientStore } from "#client/settings/client-settings.ts";
import { withFileLock } from "#extension/core/file-lock.ts";
import { layoutOf } from "#protocol/layout.ts";

function pathOf(home: string, file: ClientFile): string {
  const layout = layoutOf(home);
  switch (file) {
    case "settings":
      return layout.clientSettings;
    case "window":
      return layout.window;
    case "remotes":
      return layout.remotes;
    default:
      throw new Error(`unknown client file: ${String(file satisfies never)}`);
  }
}

function read(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined; // nothing kept yet
    } else {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export function tuiClientStore(home: string): ClientStore {
  return {
    read: async (file) => read(pathOf(home, file)),
    update: async (file, change) => {
      const path = pathOf(home, file);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      return withFileLock(`${path}.lock`, () => {
        const next = change(read(path));
        const temp = `${path}.${process.pid}.tmp`;
        writeFileSync(temp, `${JSON.stringify(next ?? null, null, 2)}\n`, { mode: 0o600 });
        renameSync(temp, path);
        return next;
      });
    },
    watch: (file, listener) => {
      const path = pathOf(home, file);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      // the directory: the file is replaced by a rename on every write
      const watcher = watch(dirname(path), (_event, name) => {
        if (name === basename(path) && existsSync(path)) {
          try {
            listener(read(path));
          } catch {
            // halfway through another window's write: its rename brings the next event
          }
        } else {
          // another file of the directory
        }
      });
      watcher.unref();
      return () => watcher.close();
    },
  };
}
