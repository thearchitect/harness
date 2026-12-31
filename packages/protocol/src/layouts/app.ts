// The phone app's client store: its steps, applied by app/layout.ts, its number in layout.json among
// the app's documents (a `store-layout` document).

import { defineLayout } from "./sequence.ts";

export const APP_LAYOUT = defineLayout("app", [
  { number: 1, name: "transcripts-cache-removed", does: "the cache's transcripts/ removed: the copies of transcripts of the versions before the client's store" },
]);
