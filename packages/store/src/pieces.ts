// A file made in pieces, its earlier pieces kept across a crash: each piece is written into a part
// beside the file (`<name>.part`) at its offset and synced before the next is asked for, so a part's
// size is always bytes really written — what a copy resumed after a restart takes as done. A part
// made whole takes the file's place by a rename (its time given first), and the directory is synced
// so the rename itself is kept: a reader sees no file, or the file whole. The client's copies of the
// files shown in sessions (client/files/) are made so; whatever else harness writes whole goes
// through writeAtomic (atomic.ts).

import { mkdir, open, rename, utimes } from "node:fs/promises";
import { dirname } from "node:path";
import { syncDirectory } from "./atomic.ts";

/** A piece written into `part` at `offset`, what lay past it cut off, and synced; the directory is made (private) where it is not. */
export async function writePiece(part: string, offset: number, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(part), { recursive: true, mode: 0o700 });
  const handle = await open(part, offset === 0 ? "w" : "r+", 0o600);
  try {
    await handle.truncate(offset);
    await handle.write(bytes, 0, bytes.length, offset);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** A part made whole: given its modification time (ms), renamed to `path`, the rename kept. */
export async function sealPieces(part: string, path: string, modified: number): Promise<void> {
  const at = new Date(modified);
  await utimes(part, at, at);
  await rename(part, path);
  syncDirectory(dirname(path));
}
