// The phone app's client store's layout (protocol/layouts/app.ts): its steps applied when the app
// connects, before its store opens; its number in `layout.json` among the app's documents (a
// `store-layout` document), written beside and moved in place as the app's other files.

import { Directory, File, Paths } from "expo-file-system";
import { APP_LAYOUT } from "#protocol/layouts/app.ts";
import { runLayoutSteps, type LayoutNote } from "#protocol/layouts/sequence.ts";

/** The app's store in its layout: what its steps did; LayoutTooNew for a store of a newer harness. */
export async function openStoreLayout(): Promise<LayoutNote[]> {
  const record = new File(Paths.document, "layout.json");
  const pending = new File(Paths.document, "layout.json.next");
  return await runLayoutSteps({
    layout: APP_LAYOUT,
    path: "the app's store",
    read: async () => {
      // a write cut short before its move: the file it was to become
      const stored = record.exists ? record : pending;
      return stored.exists ? parsed(await stored.text()) : undefined;
    },
    record: async (value) => {
      if (!pending.exists) {
        pending.create();
      } else {
        // a write cut short before: written over
      }
      await pending.write(JSON.stringify(value));
      if (record.exists) {
        record.delete();
      } else {
        // the first write
      }
      pending.move(record);
    },
    steps: {
      "transcripts-cache-removed": async () => {
        const old = new Directory(Paths.cache, "transcripts");
        if (old.exists) {
          old.delete();
          return { removed: old.uri };
        } else {
          return undefined; // none left by an earlier version
        }
      },
    },
  });
}

/** A record's text, parsed; a text that is no JSON stays as it is, a record that does not decode (told). */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
