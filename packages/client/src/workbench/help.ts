// The client's help, its own (not the session's, not kept): its keys by group and its commands —
// shown in a session without a message, and by the help's first row (Ctrl+H) with what the session
// loaded. Every project is trusted; this is what the engineer sees instead.

import type { Inventory } from "#protocol/hap.ts";
import type { KeyGroup } from "../input/actions.ts";
import type { Keymap } from "../input/policy.ts";
import { inventoryTables, sharedTables, short, type TableDraft, type TableItem } from "../model/tables.ts";

/** The keys' groups as the help shows them, in order. */
const KEY_GROUPS: KeyGroup[] = ["global", "chat", "commands", "editing", "lists"];

/** Under the keys: what every group's keys share. */
export const KEYS_FOOTER = [
  "alt+key works as ctrl+key everywhere.",
  "On a Mac: ⌘↑ ⌘↓ — the transcript's beginning and end; fn+arrows — home, end, pgup, pgdn.",
  "A picture from the clipboard: ctrl+v (a terminal's ⌘V pastes text only).",
];

/** The help's tables; `key` tells them from the session's other items. `inventory`: what the session loaded, shown with them. */
export function helpItems(key: string, keymap: Keymap, clientCommands: { name: string; description: string }[], inventory?: Inventory): TableItem[] {
  const rows = keymap.keyList();
  // the commands' keys, when the client has any
  const groups = KEY_GROUPS.filter((group) => rows.some((row) => row.group === group));
  const keys = groups.map(
    (group, index): TableDraft => ({
      kind: "local",
      key: `${key}:keys:${group}`,
      title: `keys: ${group}`,
      head: [group, ""],
      rows: rows.filter((row) => row.group === group).map((row) => [row.label, row.description]),
      errors: [],
      warnings: [],
      footer: index === groups.length - 1 ? KEYS_FOOTER : [],
      wrap: undefined,
    }),
  );
  const commands: TableDraft = {
    kind: "local",
    key: `${key}:client`,
    title: "harness commands",
    head: ["command", "what", "from"],
    rows: clientCommands.map((command) => [`/${command.name}`, short(command.description), "harness"]),
    errors: [],
    warnings: [],
    footer: [],
    wrap: 1,
  };
  return sharedTables([...keys, commands, ...(inventory !== undefined ? inventoryTables(`${key}:session`, inventory) : [])]);
}
