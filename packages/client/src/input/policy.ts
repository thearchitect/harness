// The one policy of the keyboard: a key in a mode either acts (a workbench action) or belongs to
// the mode's owner (the field, the dialog, the list, the terminal). Both UIs turn their key into its
// name (pi-tui's: `ctrl+n`, `alt+/`, `shift+tab`), ask their keymap's `route`, and do what it says.
//
// A keymap is the client's: the global actions' keys (actions.ts), each overridable in the client's
// settings (`keys.<action id>`: a key, still taken with Ctrl and with Alt). An override that names no
// global action, or takes a key editing, the chat, Ctrl/Alt+1…9 or another action has, is left out
// and said in `problems`.

import { CHAT_ACTIONS, GLOBAL_ACTIONS, globalKeys, hintOf, TAB_GOTO, type ActionId, type GlobalActionId } from "./actions.ts";
import { editingKeys } from "./editing.ts";
import type { Mode } from "./modes.ts";

export type Route = { kind: "action"; action: ActionId } | { kind: "owner" };

const CHAT_KEYS: ReadonlyMap<string, ActionId> = new Map(Object.entries(CHAT_ACTIONS).flatMap(([action, spec]) => spec.keys.map((key) => [key, action as ActionId] as const)));

/** The actions that mean something in the chat alone. */
const CHAT_ONLY = new Set<ActionId>(["clipboard.copy", "clipboard.paste"]);

/** The keys of the chat field's open completion (pi-tui's editor's): ↑↓ choose, PgUp/PgDn page, Tab and Enter put in, Esc closes. */
const COMPLETION_KEYS = new Set(["up", "down", "pageUp", "pageDown", "tab", "enter", "escape"]);

/** The prefix of an override in the client's settings. */
export const KEY_SETTING = "keys.";

export class Keymap {
  /** Overrides left out, and why. */
  readonly problems: string[] = [];
  private readonly keys = new Map<GlobalActionId, string>();
  private readonly global = new Map<string, ActionId>();

  constructor(settings: Record<string, unknown> = {}) {
    for (const [action, spec] of Object.entries(GLOBAL_ACTIONS)) {
      this.keys.set(action as GlobalActionId, spec.key);
    }
    // the keys an override may not take: editing's, the chat's, the tabs' numbers
    const reserved = new Set([...editingKeys(), ...CHAT_KEYS.keys(), ...TAB_GOTO.flatMap((goto) => globalKeys(goto.key))]);
    for (const [setting, value] of Object.entries(settings)) {
      if (!setting.startsWith(KEY_SETTING)) {
        continue; // another setting
      } else {
        const action = setting.slice(KEY_SETTING.length);
        const taken = typeof value === "string" ? [...this.keys].find(([other, key]) => other !== action && key === value)?.[0] : undefined;
        if (!(action in GLOBAL_ACTIONS)) {
          this.problems.push(`${setting}: no such action (${Object.keys(GLOBAL_ACTIONS).join(", ")})`);
        } else if (typeof value !== "string" || value === "" || value.includes("+")) {
          this.problems.push(`${setting}: a key without modifiers is expected (it is taken with Ctrl and with Alt), got ${JSON.stringify(value)}`);
        } else if (globalKeys(value).some((key) => reserved.has(key))) {
          this.problems.push(`${setting}: ${hintOf(value)} edits the message or belongs to the chat or the tabs' numbers`);
        } else if (taken !== undefined) {
          this.problems.push(`${setting}: ${hintOf(value)} is ${taken}'s`);
        } else {
          this.keys.set(action as GlobalActionId, value);
        }
      }
    }
    for (const [action, key] of this.keys) {
      for (const name of globalKeys(key)) {
        this.global.set(name, action);
      }
    }
    for (const goto of TAB_GOTO) {
      for (const name of globalKeys(goto.key)) {
        this.global.set(name, goto.action);
      }
    }
  }

  /** The key of a global action (taken with Ctrl and with Alt). */
  keyOf(action: GlobalActionId): string {
    return this.keys.get(action) ?? GLOBAL_ACTIONS[action].key;
  }

  /** How a global action's key reads in hints: `Ctrl/Alt+N`. */
  hint(action: GlobalActionId): string {
    return hintOf(this.keyOf(action));
  }

  /** Every key the policy may route to an action (the TUI matches a key's bytes against these). */
  routedKeys(): string[] {
    return [...this.global.keys(), ...CHAT_KEYS.keys()];
  }

  route(mode: Mode, key: string | undefined): Route {
    const global = key !== undefined ? this.global.get(key) : undefined;
    const chat = key !== undefined ? CHAT_KEYS.get(key) : undefined;
    switch (mode.kind) {
      case "capture":
        // everything is the captor's but the terminal's way out, and the prompt editor's own key
        // (taken, and nothing happens: only the editor's exit closes it)
        return (mode.owner === "terminal" && global === "terminal.toggle") || (mode.owner === "prompt" && global === "prompt.edit") ? { kind: "action", action: global } : { kind: "owner" };
      case "chat":
        if (mode.completing && key !== undefined && COMPLETION_KEYS.has(key)) {
          return { kind: "owner" }; // the open completion's: choose, page, put in, close
        } else {
          return global !== undefined ? { kind: "action", action: global } : chat !== undefined ? { kind: "action", action: chat } : { kind: "owner" };
        }
      case "dialog":
      case "panel":
        return global !== undefined && !CHAT_ONLY.has(global) ? { kind: "action", action: global } : { kind: "owner" };
      default:
        throw new Error(`unknown mode: ${JSON.stringify(mode satisfies never)}`);
    }
  }

  /** The global action of a key in any mode but capture (the panel's list, hints). */
  globalActionOf(key: string): ActionId | undefined {
    return this.global.get(key);
  }

  /** Every action with its keys and what it does, as the panel and the documentation list them. */
  actionList(): { id: ActionId; keys: string; description: string }[] {
    return [
      ...Object.entries(GLOBAL_ACTIONS).map(([id, spec]) => ({ id: id as ActionId, keys: this.hint(id as GlobalActionId), description: spec.description })),
      { id: "tabs.goto.1" as ActionId, keys: "Ctrl/Alt+1…9", description: "The tab of that number" },
      ...Object.entries(CHAT_ACTIONS).map(([id, spec]) => ({ id: id as ActionId, keys: spec.keys.join(", "), description: spec.description })),
    ];
  }
}

/** The keys as they come, without overrides of a client. */
export const DEFAULT_KEYMAP = new Keymap();

const keymaps = new WeakMap<Record<string, unknown>, Keymap>();

/** The keymap of a client's settings (ClientSettings.values), one per their state. */
export function keymapOf(settings: Record<string, unknown>): Keymap {
  const known = keymaps.get(settings);
  if (known !== undefined) {
    return known;
  } else {
    const keymap = new Keymap(settings);
    keymaps.set(settings, keymap);
    return keymap;
  }
}
