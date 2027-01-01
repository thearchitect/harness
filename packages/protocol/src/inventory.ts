// What a session loaded, as the session itself keeps it: an entry (`harness-inventory`, never the
// model's) its agent appends when it starts and after a reload, when the set differs from the last
// one recorded. The first one of a session without messages is shown whole, the first one of a
// session that talked before is the point changes are counted from (not shown), later ones show what
// changed. Every entry holds the whole set, so a client knows it from the latest one.

import type { Inventory, InventoryKind, InventorySource } from "./hap.ts";
import { byCodePoint } from "./order.ts";
import { ENTRY_TYPES } from "./documents/entries.ts";

export const INVENTORY_ENTRY = ENTRY_TYPES.inventory.type;

/** A row of the set, as it is compared: what it is, its name, where it comes from. */
export type InventoryRow = { what: InventoryKind | "command" | "problem" | "warning"; name: string; from: string };

export type InventoryEntryData = {
  inventory: Inventory;
  /** `full`: the set, shown whole; `baseline`: where changes are counted from, not shown; `changes`: what changed. */
  shown: "full" | "baseline" | "changes";
  added?: InventoryRow[];
  removed?: InventoryRow[];
};

/** Where a resource comes from, as it reads: harness, user, project, a package's name. */
export function sourceLabel(from: InventorySource): string {
  switch (from.kind) {
    case "harness":
    case "user":
    case "project":
      return from.kind;
    case "package":
      return from.name;
    default:
      throw new Error(`unknown source: ${JSON.stringify(from satisfies never)}`);
  }
}

/** The set as rows: a command by its name and where it comes from (not its description); an entry without warnings has none. */
export function inventoryRows(inventory: Inventory): InventoryRow[] {
  return [
    ...inventory.resources.map((resource): InventoryRow => ({ what: resource.kind, name: resource.name, from: sourceLabel(resource.from) })),
    ...inventory.commands.map((command): InventoryRow => ({ what: "command", name: `/${command.name}`, from: sourceLabel(command.from) })),
    ...inventory.problems.map((problem): InventoryRow => ({ what: "problem", name: problem, from: "" })),
    ...(inventory.warnings ?? []).map((warning): InventoryRow => ({ what: "warning", name: warning, from: "" })),
  ];
}

function rowKey(row: InventoryRow): string {
  return `${row.what}\t${row.name}\t${row.from}`;
}

/** What `after` has that `before` had not, and the other way round, in a stable order. */
export function inventoryChanges(before: Inventory, after: Inventory): { added: InventoryRow[]; removed: InventoryRow[] } {
  const was = new Map(inventoryRows(before).map((row) => [rowKey(row), row]));
  const now = new Map(inventoryRows(after).map((row) => [rowKey(row), row]));
  const only = (rows: Map<string, InventoryRow>, other: Map<string, InventoryRow>): InventoryRow[] =>
    [...rows.entries()]
      .filter(([key]) => !other.has(key))
      .sort(([a], [b]) => byCodePoint(a, b))
      .map(([, row]) => row);
  return { added: only(now, was), removed: only(was, now) };
}

/**
 * The entry a session gets for the set it loaded now: none when it equals the last one recorded;
 * the whole set in a session without messages, the point to count from in one that talked; the
 * changes otherwise.
 */
export function nextInventoryEntry(previous: InventoryEntryData | undefined, inventory: Inventory, talked: boolean): InventoryEntryData | undefined {
  if (previous === undefined) {
    return { inventory, shown: talked ? "baseline" : "full" };
  } else {
    const { added, removed } = inventoryChanges(previous.inventory, inventory);
    if (added.length === 0 && removed.length === 0) {
      return undefined; // the same set
    } else {
      return { inventory, shown: "changes", added, removed };
    }
  }
}
