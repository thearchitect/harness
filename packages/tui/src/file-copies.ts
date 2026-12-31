// The disk under the TUI's copies of shown files (client/files/ CopyStore): pieces written into a
// part at their offsets, a part sealed into its place with the file's time, a session's copies
// removed whole.

import { mkdir, open, rename, rm, stat, utimes } from "node:fs/promises";
import { dirname } from "node:path";
import type { CopyStore } from "#client/files/files.ts";

export const fileCopies: CopyStore = {
  async stat(path) {
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        return undefined;
      } else {
        throw error;
      }
    });
    return info !== undefined && info.isFile() ? { size: info.size, modified: Math.floor(info.mtimeMs) } : undefined;
  },

  async write(path, offset, bytes) {
    await mkdir(dirname(path), { recursive: true });
    const handle = await open(path, offset === 0 ? "w" : "r+");
    try {
      await handle.truncate(offset);
      await handle.write(bytes, 0, bytes.length, offset);
    } finally {
      await handle.close();
    }
  },

  async seal(part, path, modified) {
    const at = new Date(modified);
    await utimes(part, at, at);
    await rename(part, path);
  },

  async remove(path) {
    await rm(path, { recursive: true, force: true });
  },
};
