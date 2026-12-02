// Where the TUI keeps its own (client-settings.ts): this machine's ~/.harness/client/ — the interface
// settings, the window's view and the other hubs, shared by every TUI window of the machine. Writes
// go under the file's lock on the file as it is then; another window's write reaches this one.

import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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
      // the directory: the file is replaced by a rename on every write, and a system may name either
      // file of the rename (or none: macOS's FSEvents coalesce): any event reads the file again, and a
      // content not seen yet is told
      let seen = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      const watcher = watch(dirname(path), () => {
        const text = existsSync(path) ? readFileSync(path, "utf8") : undefined;
        if (text !== undefined && text !== seen) {
          try {
            const value = JSON.parse(text) as unknown;
            seen = text;
            listener(value);
          } catch {
            // halfway through another window's write: its rename brings the next event
          }
        } else {
          // nothing new in the file: another file of the directory, or the same content again
        }
      });
      watcher.unref();
      return () => watcher.close();
    },
  };
}
