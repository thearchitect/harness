// A client's files as documents (protocol/documents): its interface settings, its window's view and
// its other hubs, the same formats in every client whatever keeps them (a TUI's files, the hub for a
// web client, the app's files). A value is decoded when read — an earlier format migrated — and
// written in the current format; one that does not decode is the file's initial state and told; a
// newer format is never written over.

import { decode, encode, type DocumentDef, type DocumentProblem, type DocumentValue } from "#protocol/documents/document.ts";
import { CLIENT_SETTINGS, REMOTES, WINDOW } from "#protocol/documents/kinds.ts";
import type { ClientFile, ClientStore } from "./client-settings.ts";

export const CLIENT_DOCUMENTS = { settings: CLIENT_SETTINGS, window: WINDOW, remotes: REMOTES } as const satisfies Record<ClientFile, DocumentDef>;

export type ClientValue<F extends ClientFile> = DocumentValue<(typeof CLIENT_DOCUMENTS)[F]>;

/** A write to a client file of a newer format than this client's. */
export class ClientFileReadOnly extends Error {}

/** A file's value as read: decoded, or its initial state (the problem told to the store's window). */
export function readClientFile<F extends ClientFile>(store: ClientStore, file: F, raw: unknown): ClientValue<F> {
  const def = CLIENT_DOCUMENTS[file] as DocumentDef;
  if (raw === undefined) {
    return def.initial() as ClientValue<F>;
  } else {
    const decoded = decode(def, raw);
    if (decoded.ok) {
      return decoded.value as ClientValue<F>;
    } else {
      const problem: DocumentProblem = { kind: def.kind, path: `the client's ${file}`, problem: decoded.problem, detail: decoded.detail, ...(decoded.problem === "invalid" ? { restored: "initial" as const } : {}) };
      store.problem?.(problem);
      return def.initial() as ClientValue<F>;
    }
  }
}

/** Reads a file. */
export async function loadClientFile<F extends ClientFile>(store: ClientStore, file: F): Promise<ClientValue<F>> {
  return readClientFile(store, file, await store.read(file));
}

/** Changes a file as it is now and writes it in the current format; a newer format is left as it is. */
export async function updateClientFile<F extends ClientFile>(store: ClientStore, file: F, change: (current: ClientValue<F>) => ClientValue<F>): Promise<ClientValue<F>> {
  const def = CLIENT_DOCUMENTS[file] as DocumentDef;
  let next: ClientValue<F> | undefined;
  await store.update(file, (raw) => {
    const decoded = raw === undefined ? undefined : decode(def, raw);
    if (decoded !== undefined && !decoded.ok && decoded.problem === "newer") {
      throw new ClientFileReadOnly(`the client's ${file}: ${decoded.detail}`);
    } else {
      next = change(readClientFile(store, file, raw));
      return encode(def, next);
    }
  });
  return next as ClientValue<F>;
}
