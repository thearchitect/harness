// /cfg:keys, the same model in every UI: the global actions, each with its keys as chips — its
// default first (struck while another action's own key has it), its own keys (the client's
// settings, policy.ts Keymap), an empty slot last. A key pressed on the selected chip is set at once:
// on the slot it is added (a new slot follows), on an own key it replaces it, on the default it is
// added (a default stays). The key is the one the chord reads as (keys.ts KeyRead), taken with Ctrl
// and with Alt alike. ↑↓ choose an action (its slot), ←→ a chip, Enter the slot, Backspace removes an
// own key, Esc closes; those keys alone, without Ctrl or Alt, are the dialog's.

import { GLOBAL_ACTIONS, hintOf, type GlobalActionId } from "#client/input/actions.ts";
import type { KeyRead } from "#client/input/keys.ts";
import { KEY_SETTING, refusal, type Keymap } from "#client/input/policy.ts";

export type KeyChip = { kind: "default"; key: string; takenBy?: GlobalActionId } | { kind: "own"; key: string } | { kind: "slot" };

export type KeysRow = { action: GlobalActionId; label: string; chips: KeyChip[] };

export type KeysLine = { level: "info" | "warning"; text: string };

export type KeysDialogDeps = {
  keymap(): Keymap;
  /** Writes settings, several at once (undefined removes one). */
  save(entries: Record<string, unknown>): Promise<void>;
  changed(): void;
  close(): void;
};

export const KEYS_HINT = "↑↓ action · ←→ key · press a key: set it · Enter another · Backspace remove · Esc close · Alt works as Ctrl";

/** What a chord sets: a key without Ctrl and Alt (`k`, `shift+k`), why it does not, or nothing (a modifier alone). */
export type Chord = { kind: "key"; key: string } | { kind: "refused"; why: string } | { kind: "none" };

export function chordOf(read: KeyRead): Chord {
  const name = read.character ?? read.place ?? read.guessed;
  const parsed = name !== undefined ? /^((?:(?:ctrl|alt|shift|super)\+)*)(.+)$/.exec(name) : null;
  if (parsed === null) {
    return { kind: "none" };
  } else {
    const mods = (parsed[1] ?? "").split("+").filter((mod) => mod !== "");
    const ctrl = mods.includes("ctrl");
    const alt = mods.includes("alt");
    const key = `${mods.includes("shift") ? "shift+" : ""}${parsed[2] ?? ""}`;
    const refused = refusal(key);
    if (!ctrl && !alt) {
      return { kind: "refused", why: "a key is set with Ctrl or Alt" };
    } else if ((ctrl && alt) || mods.includes("super")) {
      return { kind: "refused", why: "Ctrl or Alt, one of them" };
    } else if (refused !== undefined) {
      return { kind: "refused", why: refused };
    } else {
      return { kind: "key", key };
    }
  }
}

const describe = (action: GlobalActionId): string => GLOBAL_ACTIONS[action].description;

export class KeysDialog {
  private readonly deps: KeysDialogDeps;
  /** The selected action's row and chip. */
  row = 0;
  chip: number;
  /** What the last key did; undefined: the selected chip's own line. */
  message: KeysLine | undefined;

  constructor(deps: KeysDialogDeps) {
    this.deps = deps;
    this.chip = this.slotOf(0);
  }

  rows(): KeysRow[] {
    const keymap = this.deps.keymap();
    return (Object.keys(GLOBAL_ACTIONS) as GlobalActionId[]).map((action) => {
      const takenBy = keymap.defaultTakenBy(action);
      const chips: KeyChip[] = [
        { kind: "default", key: GLOBAL_ACTIONS[action].key, ...(takenBy !== undefined ? { takenBy } : {}) },
        ...keymap.ownKeys(action).map((key): KeyChip => ({ kind: "own", key })),
        { kind: "slot" },
      ];
      return { action, label: describe(action), chips };
    });
  }

  /** The line under the rows: what the last key did, else what the selected chip is. */
  line(): KeysLine | undefined {
    const chip = this.rows()[this.row]?.chips[this.chip];
    if (this.message !== undefined) {
      return this.message;
    } else if (chip?.kind === "default" && chip.takenBy !== undefined) {
      return { level: "info", text: `${hintOf(chip.key)} is ${describe(chip.takenBy)}'s now: remove it there to have it back` };
    } else if (chip?.kind === "slot") {
      return { level: "info", text: "press a key with Ctrl or Alt to add it" };
    } else {
      return undefined;
    }
  }

  hint(): string {
    return KEYS_HINT;
  }

  private slotOf(row: number): number {
    return Math.max(0, (this.rows()[row]?.chips.length ?? 1) - 1);
  }

  /** ↑↓: another action, its slot. */
  move(delta: number): void {
    const count = this.rows().length;
    this.row = (this.row + delta + count) % count;
    this.chip = this.slotOf(this.row);
    this.message = undefined;
    this.deps.changed();
  }

  /** ←→: another chip of the action. */
  moveChip(delta: number): void {
    this.chip = Math.min(this.slotOf(this.row), Math.max(0, this.chip + delta));
    this.message = undefined;
    this.deps.changed();
  }

  /** Enter: the slot, to add another key. */
  toSlot(): void {
    this.chip = this.slotOf(this.row);
    this.message = undefined;
    this.deps.changed();
  }

  /** A click or a hover: that chip (what the last key did stays said while it is the same one). */
  select(row: number, chip: number): void {
    const at = Math.min(this.rows().length - 1, Math.max(0, row));
    const to = Math.min(this.slotOf(at), Math.max(0, chip));
    if (at !== this.row || to !== this.chip) {
      this.row = at;
      this.chip = to;
      this.message = undefined;
      this.deps.changed();
    } else {
      // the chip selected already
    }
  }

  /** Backspace: the selected own key goes; a default stays, a slot holds nothing. */
  async remove(): Promise<void> {
    const row = this.rows()[this.row];
    const chip = row?.chips[this.chip];
    if (row === undefined || chip === undefined) {
      return; // no row
    } else if (chip.kind === "own") {
      const rest = this.deps.keymap().ownKeys(row.action).filter((key) => key !== chip.key);
      await this.save({ [`${KEY_SETTING}${row.action}`]: rest.length > 0 ? rest : undefined }, { level: "info", text: `${hintOf(chip.key)} removed from ${row.label}` });
      this.chip = Math.min(this.chip, this.slotOf(this.row));
    } else if (chip.kind === "default") {
      this.say({ level: "info", text: "a default stays: another action's own key takes it" });
    } else {
      this.say(undefined); // the slot holds no key
    }
    this.deps.changed();
  }

  /** A key pressed on the selected chip: set at once, or why not. */
  async press(read: KeyRead): Promise<void> {
    const row = this.rows()[this.row];
    const chip = row?.chips[this.chip];
    const chord = chordOf(read);
    if (row === undefined || chip === undefined || chord.kind === "none") {
      return; // a modifier alone
    } else if (chord.kind === "refused") {
      this.say({ level: "warning", text: chord.why });
    } else {
      const key = chord.key;
      const keymap = this.deps.keymap();
      const action = row.action;
      if (keymap.liveKeys(action).includes(key)) {
        this.say({ level: "info", text: `${hintOf(key)} is ${row.label}'s already` });
      } else {
        const entries: Record<string, unknown> = {};
        // the key leaves the action that has it as its own
        const from = (Object.keys(GLOBAL_ACTIONS) as GlobalActionId[]).find((other) => other !== action && keymap.ownKeys(other).includes(key));
        if (from !== undefined) {
          const rest = keymap.ownKeys(from).filter((other) => other !== key);
          entries[`${KEY_SETTING}${from}`] = rest.length > 0 ? rest : undefined;
        } else {
          // nobody's own key
        }
        // its own default comes back as the default (struck no longer), another key is an own one
        const own = keymap.ownKeys(action);
        const index = chip.kind === "own" ? own.indexOf(chip.key) : -1;
        const keys = key === GLOBAL_ACTIONS[action].key ? own.filter((_, at) => at !== index) : index >= 0 ? own.map((other, at) => (at === index ? key : other)) : [...own, key];
        entries[`${KEY_SETTING}${action}`] = keys.length > 0 ? keys : undefined;
        // a default with this key is struck: it is this action's now
        const struck = (Object.keys(GLOBAL_ACTIONS) as GlobalActionId[]).find((other) => other !== action && GLOBAL_ACTIONS[other].key === key);
        const text = from !== undefined ? `${hintOf(key)} moved from ${describe(from)} to ${row.label}` : struck !== undefined ? `${hintOf(key)}: no longer ${describe(struck)}'s, now ${row.label}'s` : `${hintOf(key)}: ${row.label}`;
        await this.save(entries, { level: "info", text });
        this.chip = 1 + keys.indexOf(key);
      }
    }
    this.deps.changed();
  }

  close(): void {
    this.deps.close();
  }

  private say(line: KeysLine | undefined): void {
    this.message = line;
  }

  private async save(entries: Record<string, unknown>, done: KeysLine): Promise<void> {
    try {
      await this.deps.save(entries);
      this.say(done);
    } catch (error) {
      this.say({ level: "warning", text: `not saved: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
}
