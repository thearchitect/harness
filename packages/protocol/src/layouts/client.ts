// A TUI's client store (~/.harness/client): its steps, applied by store/client-layout.ts
// migrateClient, its number in client/layout.json (a `store-layout` document).

import { defineLayout } from "./sequence.ts";

export const CLIENT_LAYOUT = defineLayout("client", [
  { number: 1, name: "transcripts-cache-removed", does: "client/cache/ removed: the copies of transcripts of the versions before the client's store" },
]);
