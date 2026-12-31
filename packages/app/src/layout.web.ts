// A browser's client store's layout (protocol/layouts/web.ts), per origin as its store: its steps
// applied when the page connects, before its store opens; its number in localStorage
// `harness.layout` (a `store-layout` document). A browser without localStorage (a sandboxed page)
// runs the steps at every opening, each idempotent.

import { WEB_LAYOUT } from "#protocol/layouts/web.ts";
import { runLayoutSteps, type LayoutNote, type StepOutcome } from "#protocol/layouts/sequence.ts";

const KEY = "harness.layout";

/** IndexedDB's database of the transcripts' copies of the versions before the client's store. */
const OLD_TRANSCRIPTS = "harness-transcripts";

/** This browser's store in its layout: what its steps did; LayoutTooNew for a store of a newer harness. */
export async function openStoreLayout(): Promise<LayoutNote[]> {
  const storage = localStorageOf();
  return await runLayoutSteps({
    layout: WEB_LAYOUT,
    path: `this browser's store of ${location.origin}`,
    read: async () => {
      const text = storage?.getItem(KEY) ?? null;
      return text !== null ? parsed(text) : undefined;
    },
    record: storage !== undefined ? async (value) => storage.setItem(KEY, JSON.stringify(value)) : undefined,
    steps: { "transcripts-indexeddb-removed": removeOldTranscripts },
  });
}

/** The page's localStorage; none where the browser refuses it (a sandboxed frame throws on its access). */
function localStorageOf(): Storage | undefined {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

/** A record's text, parsed; a text that is no JSON stays as it is, a record that does not decode (told). */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Step 1: the transcripts' copies of an earlier version, when this browser has them, removed (a deletion another tab blocks is queued until it closes). */
async function removeOldTranscripts(): Promise<StepOutcome> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    return undefined; // no IndexedDB here (a private window): nothing kept
  } else if (!(await indexedDB.databases()).some((database) => database.name === OLD_TRANSCRIPTS)) {
    return undefined; // none left by an earlier version
  } else {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(OLD_TRANSCRIPTS);
      request.onsuccess = () => resolve();
      request.onblocked = () => resolve();
      request.onerror = () => reject(request.error ?? new Error(`IndexedDB ${OLD_TRANSCRIPTS} was not removed`));
    });
    return { removed: `IndexedDB ${OLD_TRANSCRIPTS}` };
  }
}
