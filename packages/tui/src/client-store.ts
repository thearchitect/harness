// Where the TUI keeps its own (client-settings.ts): this machine's ~/.harness/client/ — the interface
// settings, the window's view and the other hubs, shared by every TUI window of the machine. Writes
// go under the file's lock on the file as it is then; another window's write reaches this one.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, watch, writeFileSync } from "node:fs";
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

/** How often a window looks at a watched file itself (its watcher may miss a change). */
const WATCH_LOOK_MS = 1_000;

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
      // content not seen yet is told. A watcher is no guarantee (FSEvents miss what comes while its
      // stream starts): the file is also looked at now and then, by its stamp first
      let seen = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      let stamp = "";
      const check = (): void => {
        const stat = existsSync(path) ? statSync(path) : undefined;
        const now = stat !== undefined ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : "";
        const text = stat !== undefined && now !== stamp ? readFileSync(path, "utf8") : undefined;
        stamp = now;
        if (text !== undefined && text !== seen) {
          try {
            const value = JSON.parse(text) as unknown;
            seen = text;
            listener(value);
          } catch {
            // halfway through another window's write: its rename brings the next look
            stamp = "";
          }
        } else {
          // nothing new in the file: another file of the directory, or the same content again
        }
      };
      const watcher = watch(dirname(path), check);
      watcher.unref();
      const looking = setInterval(check, WATCH_LOOK_MS);
      looking.unref();
      return () => {
        watcher.close();
        clearInterval(looking);
      };
    },
  };
}
