// What a client shows when a session opens in its window, its own (not the session's, not kept):
// the keys as they act in this client, the commands, and what the session loaded with where each
// part comes from. Every project is trusted; this is what the engineer sees instead.

import type { Inventory, InventoryKind, InventorySource } from "#protocol/hap.ts";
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

/** A description in one short line: its first sentence, cut at 60 characters. */
function short(text: string): string {
  const sentence = (text.split(/(?<=\.)\s|\n/)[0] ?? "").replace(/\.$/, "");
  return sentence.length > 60 ? `${sentence.slice(0, 59)}…` : sentence;
}

function fromLabel(from: InventorySource): string {
  switch (from.kind) {
    case "harness":
    case "user":
    case "project":
      return from.kind;
    case "package":
      return from.source;
    default:
      throw new Error(`unknown source: ${JSON.stringify(from satisfies never)}`);
  }
}

const KIND_ORDER: InventoryKind[] = ["extension", "package", "skill", "prompt", "theme", "mcp", "subagent", "context", "system", "settings"];

export function introItems(session: string, keymap: Keymap, clientCommands: { name: string; description: string }[], inventory: Inventory): LocalItem[] {
  const keys: LocalItem = {
    kind: "local",
    key: `intro:${session}:keys`,
    title: "keys",
    head: ["key", "action"],
    rows: [
      ...keymap.actionList().map((action) => [action.keys.includes("+") && action.keys.startsWith("Ctrl/Alt") ? action.keys : action.keys.split(", ").map(keyLabel).join(" "), action.description]),
      ...EDITING,
    ],
    errors: [],
  };
  const commands: LocalItem = {
    kind: "local",
    key: `intro:${session}:commands`,
    title: "commands",
    head: ["command", "what", "from"],
    rows: [...clientCommands.map((command) => [`/${command.name}`, short(command.description), "harness"]), ...inventory.commands.map((command) => [`/${command.name}`, short(command.description), fromLabel(command.from)])],
    errors: [],
  };
  const loaded: LocalItem = {
    kind: "local",
    key: `intro:${session}:loaded`,
    title: "loaded",
    head: ["what", "name", "from"],
    rows: [...inventory.resources].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)).map((resource) => [resource.kind, resource.name, fromLabel(resource.from)]),
    errors: inventory.problems,
  };
  return [keys, commands, loaded];
}
