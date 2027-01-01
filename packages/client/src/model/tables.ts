// Tables in a transcript, the same in every client: what a session loaded (its `harness-inventory`
// entries: the whole set, or what changed) and the client's help (workbench/help.ts). Grey, no
// frame; the tables shown together share their columns' widths, so their columns start alike.

import type { Inventory, InventoryKind, InventorySource } from "#protocol/hap.ts";
import { sourceLabel, type InventoryEntryData, type InventoryRow } from "#protocol/inventory.ts";
import { byCodePoint } from "#protocol/order.ts";
import type { TranscriptItem } from "./agent-model.ts";

export type TableItem = TranscriptItem & { kind: "local" };

/** A table before its widths are shared with the others shown with it; `flex` as TableItem's, else the second column. */
export type TableDraft = Omit<TableItem, "widths" | "flex"> & { flex?: number };

/** The column a table's width leaves the rest to, unless it says another: the action, the description, the name. */
const FLEX = 1;

/**
 * The widths of the tables' columns, shared so their columns start alike: each column's longest
 * value among the tables (the flexing column takes what is left of the table's width).
 */
export function sharedTables(tables: TableDraft[]): TableItem[] {
  const columns = Math.max(...tables.map((table) => table.head.length));
  const widths = Array.from({ length: columns }, (_, column) => Math.max(0, ...tables.flatMap((table) => [table.head, ...table.rows].map((row) => (row[column] ?? "").length))));
  return tables.map((table) => ({ ...table, widths, flex: table.flex ?? FLEX }));
}

/**
 * A table's width on a line `line` characters wide: all of a narrow line (up to `TABLE_NARROW`),
 * `TABLE_SHARE` of a wide one, never less than `TABLE_NARROW` between them (no jump at the edge).
 */
export const TABLE_NARROW = 100;
export const TABLE_SHARE = 0.7;

export function tableWidth(line: number): number {
  return Math.max(Math.min(line, TABLE_NARROW), Math.floor(line * TABLE_SHARE));
}

/**
 * The widths of a table's columns on a line `line` characters wide (`gap` between columns): the
 * table `tableWidth` of it; its columns their shared widths, each at most 40% of the table, the
 * flexing one what is left.
 */
export function columnWidths(table: { head: string[]; widths: number[]; flex: number }, line: number, gap: number): number[] {
  const width = tableWidth(line);
  const fixed = table.head.map((_, column) => (column === table.flex ? 0 : Math.min(table.widths[column] ?? 0, Math.floor(width * 0.4))));
  const rest = Math.max(1, width - fixed.reduce((sum, columnWidth) => sum + columnWidth, 0) - gap * (table.head.length - 1));
  return fixed.map((columnWidth, column) => (column === table.flex ? rest : columnWidth));
}

/** A description by its first sentence (it wraps in its column). */
export function short(text: string): string {
  return (text.split(/(?<=\.)\s|\n/)[0] ?? "").replace(/\.$/, "");
}

const FROM_ORDER: InventorySource["kind"][] = ["harness", "user", "project", "package"];

const KIND_ORDER: InventoryKind[] = ["extension", "package", "skill", "prompt", "theme", "mcp", "context", "system", "settings"];

/** The whole set: the session's commands and what it loaded, its problems and then its warnings under them. `key`: whose tables. */
export function inventoryTables(key: string, inventory: Inventory): TableDraft[] {
  const commands: TableDraft = {
    kind: "local",
    key: `${key}:commands`,
    title: "commands",
    head: ["command", "what", "from"],
    rows: inventory.commands.map((command) => [`/${command.name}`, short(command.description), sourceLabel(command.from)]),
    errors: [],
    warnings: [],
    footer: [],
    // a command's description: whole, in its column
    wrap: 1,
  };
  const loaded: TableDraft = {
    kind: "local",
    key: `${key}:loaded`,
    title: "loaded",
    head: ["what", "name", "from"],
    // by where they come from (harness, the user, the project, then each package), then by kind
    rows: [...inventory.resources]
      .sort((a, b) => FROM_ORDER.indexOf(a.from.kind) - FROM_ORDER.indexOf(b.from.kind) || byCodePoint(sourceLabel(a.from), sourceLabel(b.from)) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
      .map((resource) => [resource.kind, resource.name, sourceLabel(resource.from)]),
    errors: inventory.problems,
    // an entry written before warnings has none
    warnings: inventory.warnings ?? [],
    footer: [],
    wrap: undefined,
  };
  return [commands, loaded];
}

/** What changed of what the session loaded: `+` added, `−` removed. */
function changesTable(key: string, added: InventoryRow[], removed: InventoryRow[]): TableDraft {
  const row = (sign: string) => (change: InventoryRow) => [sign, change.what, change.name, change.from];
  return {
    kind: "local",
    key: `${key}:changed`,
    title: "changed",
    head: ["", "what", "name", "from"],
    rows: [...added.map(row("+")), ...removed.map(row("−"))],
    errors: [],
    warnings: [],
    footer: [],
    flex: 2,
    wrap: 2,
  };
}

/** The items a `harness-inventory` entry shows: the whole set, what changed, or nothing (the point changes are counted from). */
export function inventoryItems(key: string, data: InventoryEntryData): TableItem[] {
  switch (data.shown) {
    case "full":
      return sharedTables(inventoryTables(key, data.inventory));
    case "changes":
      return sharedTables([changesTable(key, data.added ?? [], data.removed ?? [])]);
    case "baseline":
      return [];
    default:
      throw new Error(`unknown inventory entry: ${JSON.stringify(data.shown satisfies never)}`);
  }
}
