// The hub's store, the home (~/.harness): its steps, applied by store/home.ts migrateHome, its number
// in home.json (the `home` document's `layout`).

import { defineLayout } from "./sequence.ts";

export const HUB_LAYOUT = defineLayout("hub", [
  { number: 1, name: "counted", does: "nothing: the layout harness made before it was counted" },
  {
    number: 2,
    name: "one-browser",
    does: "one browser: browser/profiles/default moved to browser/profile, browser/profiles.json removed, the other profiles moved to browser/profiles-unused",
  },
  {
    number: 3,
    name: "magic-context-copied",
    does: "what magic-context kept before harness had its own (its data and its user configuration) copied into magic-context/, the originals untouched",
  },
  {
    number: 4,
    name: "browser-host-log-dated",
    does: "the browser host's one log file, log/browser-host.stderr, moved into its day's file log/browser-host/<day of its last change>.stderr, removed in time as the others",
  },
  {
    number: 5,
    name: "command-output-in-store",
    does: "the commands' and tasks' old output — bash/<time>-<call>/ and tasks/<time>-<call>/ holding combined.log, in every session's workspace — removed: harness keeps output in log/commands/ now; nothing else of a workspace is touched",
  },
]);
