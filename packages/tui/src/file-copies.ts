// The disk under the TUI's copies of shown files (client/files/ CopyStore): pieces written into a
// part at their offsets and a part sealed into its place with the file's time, through the store
// (store/pieces.ts); a session's copies removed whole.

import { rm, stat } from "node:fs/promises";
import type { CopyStore } from "#client/files/files.ts";
import { sealPieces, writePiece } from "#store/pieces.ts";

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

  write: writePiece,

  seal: sealPieces,

  async remove(path) {
    await rm(path, { recursive: true, force: true });
  },
};
