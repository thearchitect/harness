// files_get: a file in pieces. A piece, the file's size and its modification time are read on one
// descriptor, so they tell of the same file: a client that sees the size or time change between
// pieces knows the file changed under it (client/files/), and a file of any size never goes in one
// frame.

import { open } from "node:fs/promises";
import { FILES_GET_PIECE } from "#protocol/hub.ts";

export type FilePiece = { offset: number; size: number; modified: number; bytes: Buffer };

/**
 * At most `length` bytes of a file from `offset` (never more than FILES_GET_PIECE), with its size and
 * modification time (ms) at the read. `owner`: the uid the file must belong to (one in a directory
 * every user writes to, /tmp).
 */
export async function readPiece(path: string, offset: number, length: number, owner?: number): Promise<FilePiece> {
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    const modified = Math.floor(info.mtimeMs);
    if (!info.isFile()) {
      throw new Error(`${path} is not a regular file`);
    } else if (owner !== undefined && info.uid !== owner) {
      throw new Error(`${path} is another user's`);
    } else if (offset >= info.size) {
      return { offset, size: info.size, modified, bytes: Buffer.alloc(0) };
    } else {
      const wanted = Math.min(length, FILES_GET_PIECE, info.size - offset);
      const buffer = Buffer.alloc(wanted);
      const { bytesRead } = await handle.read(buffer, 0, wanted, offset);
      return { offset, size: info.size, modified, bytes: buffer.subarray(0, bytesRead) };
    }
  } finally {
    await handle.close();
  }
}
