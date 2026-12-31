// A file of a hub in pieces (files_get, protocol 19): one piece, or the whole file gathered in
// memory (the web's and the app's actions, an exported session). A file that changes between its
// pieces (its size or time not the first piece's) is read again from its start, once.

import { FILES_GET_PIECE } from "#protocol/hub.ts";
import type { HubApi } from "../model/client-model.ts";

/** What reads a hub's files: its requests. */
export type FileReader = Pick<HubApi, "request">;

/** A piece of a file, with the file's size and modification time (ms) at the read. */
export type Piece = { size: number; modified: number; bytes: Uint8Array };

export function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** One piece from `offset` (at most FILES_GET_PIECE). */
export async function readPiece(connection: FileReader, path: string, offset: number): Promise<Piece> {
  const piece = await connection.request("files_get", { path, offset, length: FILES_GET_PIECE });
  return { size: piece.size, modified: piece.modified, bytes: bytesOf(piece.base64) };
}

/** The whole file as it is now, with its size and time; read again once when it changes meanwhile. */
export async function readWhole(connection: FileReader, path: string): Promise<Piece> {
  for (let attempt = 1; ; attempt += 1) {
    const first = await readPiece(connection, path, 0);
    const pieces = [first.bytes];
    let got = first.bytes.length;
    let changed = false;
    while (got < first.size && !changed) {
      const piece = await readPiece(connection, path, got);
      if (piece.size !== first.size || piece.modified !== first.modified || piece.bytes.length === 0) {
        changed = true;
      } else {
        pieces.push(piece.bytes);
        got += piece.bytes.length;
      }
    }
    if (!changed) {
      const bytes = new Uint8Array(got);
      let at = 0;
      for (const piece of pieces) {
        bytes.set(piece, at);
        at += piece.length;
      }
      return { size: first.size, modified: first.modified, bytes };
    } else if (attempt >= 2) {
      throw new Error(`${path} changed while it was read`);
    } else {
      // read again from its start
    }
  }
}
