// A browser's client store (per origin): its steps, applied by app/layout.web.ts, its number in
// localStorage `harness.layout` (a `store-layout` document).

import { defineLayout } from "./sequence.ts";

export const WEB_LAYOUT = defineLayout("web", [
  { number: 1, name: "transcripts-indexeddb-removed", does: "IndexedDB harness-transcripts removed: the copies of transcripts of the versions before the client's store" },
]);
