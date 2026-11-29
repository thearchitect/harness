// What a client shows in a session opened in its window, its own (not the session's, not kept): the
// keys as they act in this client, the commands, and what the session loaded with where each part
// comes from — in a session without a message, and when what it shows changed since this client last
// showed it to the session (a restart, `/reload`). Every project is trusted; this is what the engineer
// sees instead.

import type { Inventory, InventoryKind, InventorySource } from "#protocol/hap.ts";
import { byCodePoint } from "#protocol/order.ts";
import type { TranscriptItem } from "../model/agent-model.ts";
import type { Keymap } from "../input/policy.ts";

type LocalItem = TranscriptItem & { kind: "local" };

/** A key as it reads: `Ctrl+Enter`, `Shift+Tab`, `PgUp`. */
export function keyLabel(key: string): string {
  const names: Record<string, string> = { pageUp: "PgUp", pageDown: "PgDn", escape: "Esc", enter: "Enter", tab: "Tab", up: "↑", down: "↓", left: "←", right: "→" };
  return key
    .split("+")
    .map((part) => names[part] ?? (part.length === 1 ? part.toUpperCase() : `${part.charAt(0).toUpperCase()}${part.slice(1)}`))
    .join("+");
}

/** Editing a field: no action of the policy, the same in every client. */
const EDITING: [string, string][] = [
  ["← → ↑ ↓ Home End", "Cursor"],
  ["Ctrl/Alt+← →", "Word"],
  ["Backspace Delete", "Delete"],
  ["Ctrl/Alt+Backspace Delete", "Delete a word"],
  ["Ctrl/Alt+Z", "Undo"],
];

/** A description by its first sentence (it wraps in its column). */
function short(text: string): string {
  return (text.split(/(?<=\.)\s|\n/)[0] ?? "").replace(/\.$/, "");
}

/**
 * The widths of the tables' columns, shared so their columns start alike: each column's longest
 * value among the tables (the flexing column takes what is left of the table's width).
 */
function sharedWidths(tables: { head: string[]; rows: string[][] }[]): number[] {
  const columns = Math.max(...tables.map((table) => table.head.length));
  return Array.from({ length: columns }, (_, column) => Math.max(0, ...tables.flatMap((table) => [table.head, ...table.rows].map((row) => (row[column] ?? "").length))));
}

/** The column of every intro table that takes what its width leaves: the action, the description, the name. */
const FLEX = 1;

function fromLabel(from: InventorySource): string {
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

const FROM_ORDER: InventorySource["kind"][] = ["harness", "user", "project", "package"];

const KIND_ORDER: InventoryKind[] = ["extension", "package", "skill", "prompt", "theme", "mcp", "subagent", "context", "system", "settings"];

/** The intro's tables; `id` tells their keys from those of the session's other intros. */
export function introItems(id: string, keymap: Keymap, clientCommands: { name: string; description: string }[], inventory: Inventory): LocalItem[] {
  const keys: Omit<LocalItem, "widths" | "flex"> = {
    kind: "local",
    key: `intro:${id}:keys`,
    title: "keys",
    head: ["key", "action"],
    rows: [
      ...keymap.actionList().map((action) => [action.keys.includes("+") && action.keys.startsWith("Ctrl/Alt") ? action.keys : action.keys.split(", ").map(keyLabel).join(" "), action.description]),
      ...EDITING,
    ],
    errors: [],
    wrap: undefined,
  };
  const commands: Omit<LocalItem, "widths" | "flex"> = {
    kind: "local",
    key: `intro:${id}:commands`,
    title: "commands",
    head: ["command", "what", "from"],
    rows: [...clientCommands.map((command) => [`/${command.name}`, short(command.description), "harness"]), ...inventory.commands.map((command) => [`/${command.name}`, short(command.description), fromLabel(command.from)])],
    errors: [],
    // a command's description: whole, in its column
    wrap: 1,
  };
  const loaded: Omit<LocalItem, "widths" | "flex"> = {
    kind: "local",
    key: `intro:${id}:loaded`,
    title: "loaded",
    head: ["what", "name", "from"],
    // by where they come from (harness, the user, the project, then each package), then by kind
    rows: [...inventory.resources]
      .sort((a, b) => FROM_ORDER.indexOf(a.from.kind) - FROM_ORDER.indexOf(b.from.kind) || byCodePoint(fromLabel(a.from), fromLabel(b.from)) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
      .map((resource) => [resource.kind, resource.name, fromLabel(resource.from)]),
    errors: inventory.problems,
    wrap: undefined,
  };
  const widths = sharedWidths([keys, commands, loaded]);
  return [keys, commands, loaded].map((table) => ({ ...table, widths, flex: FLEX }));
}

/**
 * What the intro's tables show, as one value: each table's rows by what they name, in any order (a
 * key and its action, a command and where it comes from — not its description —, a resource), and
 * the problems. Two sets alike give the same value.
 */
export function introFingerprint(items: LocalItem[]): string {
  const named = items.map((item) => {
    const rows = item.rows.map((row) => (item.title === "commands" ? [row[0], row[2]] : row).join("\t")).sort(byCodePoint);
    return [item.title, ...rows, ...item.errors].join("\n");
  });
  return fnv1a(named.join("\n\n"));
}

/** FNV-1a (32 bits) of a text, as hex. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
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
