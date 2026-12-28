// The one policy of the keyboard: a key in a mode either acts (a workbench action) or belongs to
// the mode's owner (the field, the dialog, the list, the terminal). Both UIs read their key (keys.ts
// KeyRead: its character, its place, the place guessed for it), take its name by `resolve`, ask their
// keymap's `route`, and do what it says.
//
// A keymap is the client's: the global actions' default keys (actions.ts) and the operator's own
// for actions and for commands (`keys.<action id>`, `keys./<command>` in the client's settings: a
// list of keys, each taken with Ctrl and with Alt; /cfg:keys sets them). An own key that is an
// action's default takes it: that default is struck. One the policy refuses (refusal), one another
// action or command has already, one naming no action, is left out and said in `problems`. Whether a
// command is there is the session's: the keymap routes its key, the workbench runs it or says why not.

import { CHAT_ACTIONS, EDITING_HELP, GLOBAL_ACTIONS, globalKeys, hintOf, keyLabel, LIST_KEYS, type ActionId, type GlobalActionId, type KeyGroup } from "./actions.ts";
import { editingKeys } from "./editing.ts";
import type { KeyRead } from "./keys.ts";
import type { Mode } from "./modes.ts";

export type Route = { kind: "action"; action: ActionId } | { kind: "command"; name: string } | { kind: "owner" };

/** What an own key is for: a global action, or a command (`/name`, run without arguments). */
export type KeyTarget = GlobalActionId | `/${string}`;

/** A target as the operator reads it: an action's description, a command's `/name`. */
export function targetLabel(target: KeyTarget): string {
  return target.startsWith("/") ? target : GLOBAL_ACTIONS[target as GlobalActionId].description;
}

const isCommand = (target: string): target is `/${string}` => target.startsWith("/");

const CHAT_KEYS: ReadonlyMap<string, ActionId> = new Map(Object.entries(CHAT_ACTIONS).flatMap(([action, spec]) => spec.keys.map((key) => [key, action as ActionId] as const)));

/** The actions that mean something in the chat alone. */
const CHAT_ONLY = new Set<ActionId>(["clipboard.paste"]);

/** A row of the keys' list: the help, the panel, `harness keys --list`. */
export type KeyRow = { group: KeyGroup; id: ActionId | undefined; keys: string[]; label: string; description: string };

/** The keys of the chat field's open completion (pi-tui's editor's): ↑↓ choose, PgUp/PgDn page, Tab and Enter put in, Esc closes. */
const COMPLETION_KEYS = new Set(["up", "down", "pageUp", "pageDown", "tab", "enter", "escape"]);

/** The prefix of an action's own keys in the client's settings. */
export const KEY_SETTING = "keys.";

/** Without the kitty protocol these Ctrl keys are other keys' bytes: Tab, a new line, Enter, Esc. */
const LEGACY_BYTES: Record<string, string> = { i: "tab", j: "a new line", m: "enter", "[": "esc" };

/** A key's own form: a key with Shift or without, its Ctrl and Alt left out (`k`, `shift+k`, `down`). */
const KEY_FORM = /^(shift\+)?([^+]+|\+)$/;

/**
 * Why a key may not be an action's (undefined: it may): its form, editing's and the chat's keys, the
 * Ctrl keys a terminal without the kitty protocol sends as other keys' bytes.
 */
export function refusal(key: string): string | undefined {
  const [ctrl = "", alt = ""] = globalKeys(key);
  const chat = CHAT_KEYS.get(ctrl) ?? CHAT_KEYS.get(alt);
  if (!KEY_FORM.test(key) || /^(ctrl|alt|super|meta)$/.test(key.replace(/^shift\+/, ""))) {
    return `a key is written without ctrl and alt ("k", "shift+k"), got ${JSON.stringify(key)}`;
  } else if (editingKeys().includes(ctrl) || editingKeys().includes(alt)) {
    return `${hintOf(key)} edits the message`;
  } else if (chat !== undefined) {
    return `${hintOf(key)} is the chat's: ${CHAT_ACTIONS[chat as keyof typeof CHAT_ACTIONS].description}`;
  } else if (key === "space") {
    return `${hintOf(key)} is the model list's: the model new sessions start with`;
  } else if (LEGACY_BYTES[key] !== undefined) {
    return `${hintOf(key)} is ${LEGACY_BYTES[key]} in a terminal without the kitty protocol`;
  } else {
    return undefined;
  }
}

export class Keymap {
  /** Own keys left out, and why. */
  readonly problems: string[] = [];
  /** Each target's own keys, in their order: the actions', then the commands' that have any. */
  private readonly own = new Map<KeyTarget, string[]>();
  /** The target whose own key took a default, by the action whose default it was. */
  private readonly taken = new Map<GlobalActionId, KeyTarget>();
  /** Each own key's target. */
  private readonly owners = new Map<string, KeyTarget>();
  private readonly global = new Map<string, ActionId>();
  /** The commands' keys (with Ctrl and with Alt) by the command they run. */
  private readonly commandKeys = new Map<string, string>();

  constructor(settings: Record<string, unknown> = {}) {
    const actions = Object.keys(GLOBAL_ACTIONS) as GlobalActionId[];
    const commands: KeyTarget[] = [];
    for (const setting of Object.keys(settings).filter((name) => name.startsWith(KEY_SETTING))) {
      const target = setting.slice(KEY_SETTING.length);
      if (isCommand(target) && target.length > 1) {
        commands.push(target);
      } else if (!(actions as string[]).includes(target)) {
        this.problems.push(`${setting}: no such action (${actions.join(", ")}), nor a command (/name)`);
      } else {
        // read below, in the actions' order
      }
    }
    // an own key is the first target's that has it: the actions in their order, then the commands
    for (const target of [...actions, ...commands]) {
      const setting = `${KEY_SETTING}${target}`;
      const value = settings[setting];
      if (value === undefined) {
        this.own.set(target, []);
      } else if (!Array.isArray(value) || value.some((key) => typeof key !== "string")) {
        this.own.set(target, []);
        this.problems.push(`${setting}: a list of keys is expected (each taken with ctrl and with alt), got ${JSON.stringify(value)}`);
      } else {
        const keys: string[] = [];
        for (const key of value as string[]) {
          const refused = refusal(key);
          const other = this.owners.get(key);
          if (refused !== undefined) {
            this.problems.push(`${setting}: ${refused}`);
          } else if (!isCommand(target) && key === GLOBAL_ACTIONS[target].key) {
            this.problems.push(`${setting}: ${hintOf(key)} is its default already`);
          } else if (other !== undefined) {
            this.problems.push(`${setting}: ${hintOf(key)} is ${other}'s`);
          } else {
            this.owners.set(key, target);
            keys.push(key);
          }
        }
        this.own.set(target, keys);
      }
    }
    for (const action of actions) {
      const taker = this.owners.get(GLOBAL_ACTIONS[action].key);
      if (taker !== undefined) {
        this.taken.set(action, taker);
      } else {
        // its default is its own
      }
    }
    for (const action of actions) {
      for (const name of this.liveKeys(action).flatMap(globalKeys)) {
        this.global.set(name, action);
      }
    }
    for (const command of commands) {
      for (const name of this.ownKeys(command).flatMap(globalKeys)) {
        this.commandKeys.set(name, command.slice(1));
      }
    }
  }

  /** A target's own keys (the client's), in their order. */
  ownKeys(target: KeyTarget): string[] {
    return [...(this.own.get(target) ?? [])];
  }

  /** The commands that have own keys, as targets (`/name`). */
  commandTargets(): KeyTarget[] {
    return [...this.own.keys()].filter((target) => isCommand(target) && (this.own.get(target)?.length ?? 0) > 0);
  }

  /** The target whose own key this is; undefined: nobody's own. */
  ownerOf(key: string): KeyTarget | undefined {
    return this.owners.get(key);
  }

  /** The target whose own key took this action's default; undefined while the default is its own. */
  defaultTakenBy(action: GlobalActionId): KeyTarget | undefined {
    return this.taken.get(action);
  }

  /** The keys a target answers to (each with Ctrl and with Alt): an action's default unless taken, then its own. */
  liveKeys(target: KeyTarget): string[] {
    const ownDefault = !isCommand(target) && !this.taken.has(target) ? [GLOBAL_ACTIONS[target].key] : [];
    return [...ownDefault, ...this.ownKeys(target)];
  }

  /** How a global action's first key reads in hints: `Ctrl+N` (Alt works alike); `—` for none. */
  hint(action: GlobalActionId): string {
    const first = this.liveKeys(action)[0];
    return first !== undefined ? hintOf(first) : "—";
  }

  /** Every key the policy may route (the TUI matches a key's bytes against these). */
  routedKeys(): string[] {
    return [...this.global.keys(), ...this.commandKeys.keys(), ...CHAT_KEYS.keys()];
  }

  /** Whether the policy may route a key: a global action's, a command's or the chat's. */
  routes(key: string | undefined): boolean {
    return key !== undefined && (this.global.has(key) || this.commandKeys.has(key) || CHAT_KEYS.has(key));
  }

  /**
   * A key's name from its read: its character's when the policy has that key, else its place's, else
   * the place guessed for it — but a guessed Alt in the session's terminal, whose shell keeps Alt+.
   * and Alt+- for itself. A key the policy has none of goes by the first name it has (to show).
   */
  resolve(read: KeyRead, mode: Mode): string | undefined {
    const shell = mode.kind === "capture" && mode.owner === "terminal" && read.guessed?.startsWith("alt+") === true;
    const guessed = shell ? undefined : read.guessed;
    if (this.routes(read.character)) {
      return read.character;
    } else if (this.routes(read.place)) {
      return read.place;
    } else if (this.routes(guessed)) {
      return guessed;
    } else {
      return read.character ?? read.place ?? guessed;
    }
  }

  route(mode: Mode, key: string | undefined): Route {
    const global = key !== undefined ? this.global.get(key) : undefined;
    const command = key !== undefined ? this.commandKeys.get(key) : undefined;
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
          return global !== undefined ? { kind: "action", action: global } : command !== undefined ? { kind: "command", name: command } : chat !== undefined ? { kind: "action", action: chat } : { kind: "owner" };
        }
      case "dialog":
      case "panel":
        return global !== undefined && !CHAT_ONLY.has(global) ? { kind: "action", action: global } : command !== undefined ? { kind: "command", name: command } : { kind: "owner" };
      default:
        throw new Error(`unknown mode: ${JSON.stringify(mode satisfies never)}`);
    }
  }

  /**
   * A key's name as an extension's component reads it: the component is drawn in the agent with the
   * default keys (library-keys.ts), so an action's own key (`ctrl+y`, `alt+y`) is that action's
   * default with the same modifier (`ctrl+e`, `alt+e`); any other key as it is.
   */
  componentKey(name: string): string {
    const modifier = name.startsWith("ctrl+") ? "ctrl+" : name.startsWith("alt+") ? "alt+" : undefined;
    const owner = modifier !== undefined ? this.owners.get(name.slice(modifier.length)) : undefined;
    if (modifier === undefined || owner === undefined) {
      return name; // no own key: no Ctrl or Alt, or nobody's
    } else if (isCommand(owner)) {
      return name; // a command's key: the component has no such action
    } else {
      return `${modifier}${GLOBAL_ACTIONS[owner].key}`;
    }
  }

  /** The global action of a key in any mode but capture (the panel's list, hints). */
  globalActionOf(key: string): ActionId | undefined {
    return this.global.get(key);
  }

  /**
   * Every key by group, as the help, the panel and `harness keys --list` show them: `keys` are the
   * names that arrive (a global action's Ctrl and Alt ones), `label` how they read (the Ctrl one).
   */
  keyList(): KeyRow[] {
    const read = (keys: readonly string[]): string => keys.map(keyLabel).join(" ");
    return [
      ...Object.keys(GLOBAL_ACTIONS).map((id): KeyRow => {
        const action = id as GlobalActionId;
        const live = this.liveKeys(action);
        return { group: "global", id: action, keys: live.flatMap(globalKeys), label: live.length > 0 ? live.map(hintOf).join(" ") : "—", description: GLOBAL_ACTIONS[action].description };
      }),
      ...Object.entries(CHAT_ACTIONS).map(([id, spec]): KeyRow => {
        // a key taken with Ctrl and with Alt reads as the Ctrl one
        const shown = spec.keys.filter((key) => !(key.startsWith("alt+") && (spec.keys as readonly string[]).includes(`ctrl+${key.slice("alt+".length)}`)));
        return { group: "chat", id: id as ActionId, keys: [...spec.keys], label: read(shown), description: spec.description };
      }),
      ...this.commandTargets().map((target): KeyRow => {
        const own = this.ownKeys(target);
        return { group: "commands", id: undefined, keys: own.flatMap(globalKeys), label: own.map(hintOf).join(" "), description: target };
      }),
      ...EDITING_HELP.map((row): KeyRow => ({ group: "editing", id: undefined, keys: row.keys, label: read(row.keys), description: row.description })),
      ...LIST_KEYS.map((row): KeyRow => ({ group: "lists", id: undefined, keys: row.keys, label: read(row.keys), description: row.description })),
    ];
  }
}

/** The keys as they come, without a client's own. */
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
