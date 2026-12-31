// /cfg:keys, the same model in every UI: the global actions, then the commands (the client's own and
// the active session's: its extensions', prompts', skills'; a command with keys the session does not
// have stays listed, marked), each with its keys as chips — an action's default first (struck while
// another's own key has it), the own keys (the client's settings, policy.ts Keymap), an empty slot
// last. A key pressed on the selected chip is set at once: on the slot it is added (a new slot
// follows), on an own key it replaces it, on the default it is added (a default stays). The key is the
// one the chord reads as (keys.ts KeyRead), taken with Ctrl and with Alt alike; a command's key runs
// it without arguments. ↑↓ choose a row (its slot), ←→ a chip, Enter the slot, Backspace removes an
// own key, Esc closes; those keys alone, without Ctrl or Alt, are the dialog's.

import { GLOBAL_ACTIONS, hintOf, type GlobalActionId } from "#client/input/actions.ts";
import type { KeyRead } from "#client/input/keys.ts";
import { KEY_SETTING, refusal, targetLabel, type Keymap, type KeyTarget } from "#client/input/policy.ts";

export type KeyChip = { kind: "default"; key: string; takenBy?: KeyTarget } | { kind: "own"; key: string } | { kind: "slot" };

/** A row: an action, or a command (`source`: whose it is; `present`: the session has it). */
export type KeysRow = { kind: "action"; target: KeyTarget; label: string; chips: KeyChip[] } | { kind: "command"; target: KeyTarget; label: string; source: string; present: boolean; chips: KeyChip[] };

export type KeysLine = { level: "info" | "warning"; text: string };

/** A command as the dialog lists it. */
export type KeysCommand = { name: string; source: string };

export type KeysDialogDeps = {
  keymap(): Keymap;
  /** The commands a key may run: the client's, the active session's. */
  commands(): Promise<KeysCommand[]>;
  /** Writes settings, several at once (undefined removes one). */
  save(entries: Record<string, unknown>): Promise<void>;
  changed(): void;
  close(): void;
};

export const KEYS_HINT = "↑↓ row · ←→ key · press a key: set it · enter another · backspace remove · esc close · alt works as ctrl";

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
      return { kind: "refused", why: "a key is set with ctrl or alt" };
    } else if ((ctrl && alt) || mods.includes("super")) {
      return { kind: "refused", why: "ctrl or alt, one of them" };
    } else if (refused !== undefined) {
      return { kind: "refused", why: refused };
    } else {
      return { kind: "key", key };
    }
  }
}

const ACTIONS = Object.keys(GLOBAL_ACTIONS) as GlobalActionId[];

export class KeysDialog {
  private readonly deps: KeysDialogDeps;
  /**
   * The selected row, by its target: rows that come or go (the session's commands listed, a command
   * gone with its last key) leave the selection on its row; `at` is where it was, for a row gone.
   */
  private selected: { target: KeyTarget; at: number } = { target: ACTIONS[0] as KeyTarget, at: 0 };
  /** The selected chip of the selected row. */
  chip: number;
  /** What the last key did; undefined: the selected chip's own line. */
  message: KeysLine | undefined;
  /** The commands listed; undefined while they are asked for. */
  commands: KeysCommand[] | undefined;
  /** Settles once the commands are listed (or their failure said). */
  readonly loaded: Promise<void>;

  constructor(deps: KeysDialogDeps) {
    this.deps = deps;
    this.chip = this.slotOf(0);
    this.loaded = deps
      .commands()
      .catch((error: unknown) => {
        this.message = { level: "warning", text: `the session's commands: ${error instanceof Error ? error.message : String(error)}` };
        return [];
      })
      .then((commands) => {
        this.commands = commands;
        this.deps.changed();
      });
  }

  rows(): KeysRow[] {
    const keymap = this.deps.keymap();
    const chipsOf = (target: KeyTarget, first: KeyChip[]): KeyChip[] => [...first, ...keymap.ownKeys(target).map((key): KeyChip => ({ kind: "own", key })), { kind: "slot" }];
    const actions = ACTIONS.map((action): KeysRow => {
      const takenBy = keymap.defaultTakenBy(action);
      return { kind: "action", target: action, label: targetLabel(action), chips: chipsOf(action, [{ kind: "default", key: GLOBAL_ACTIONS[action].key, ...(takenBy !== undefined ? { takenBy } : {}) }]) };
    });
    const listed = this.commands ?? [];
    const absent = keymap
      .commandTargets()
      .filter((target) => !listed.some((command) => `/${command.name}` === target))
      .map((target): KeysCommand & { present: false } => ({ name: target.slice(1), source: "", present: false }));
    const commands = [...listed.map((command) => ({ ...command, present: true })), ...absent].map((command): KeysRow => {
      const target: KeyTarget = `/${command.name}`;
      return { kind: "command", target, label: target, source: command.source, present: command.present, chips: chipsOf(target, []) };
    });
    return [...actions, ...commands];
  }

  /** The selected row's index now. */
  get row(): number {
    const rows = this.rows();
    const index = rows.findIndex((row) => row.target === this.selected.target);
    return index >= 0 ? index : Math.min(this.selected.at, rows.length - 1);
  }

  private selectRow(index: number): void {
    const row = this.rows()[index];
    this.selected = { target: row?.target ?? this.selected.target, at: index };
  }

  /** The row of a target, or -1. */
  rowOf(target: KeyTarget): number {
    return this.rows().findIndex((row) => row.target === target);
  }

  /**
   * The line under the rows: what the last key did, else that the commands are being read, else what
   * the selected chip is. The views keep its place when it says nothing, so the rows stay where they
   * are under the pointer (a chip the pointer selects changes the line).
   */
  line(): KeysLine | undefined {
    const row = this.rows()[this.row];
    const chip = row?.chips[this.chip];
    if (this.message !== undefined) {
      return this.message;
    } else if (this.commands === undefined) {
      return { level: "info", text: "reading the session's commands..." };
    } else if (chip?.kind === "default" && chip.takenBy !== undefined) {
      return { level: "info", text: `${hintOf(chip.key)} is ${targetLabel(chip.takenBy)}'s now: remove it there to have it back` };
    } else if (row?.kind === "command" && !row.present) {
      return { level: "info", text: `${row.label} is not in this session: its key says so there` };
    } else if (chip?.kind === "slot") {
      return { level: "info", text: row?.kind === "command" ? `press a key with ctrl or alt to run ${row.label} by it` : "press a key with ctrl or alt to add it" };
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

  /** ↑↓: another row, its slot. */
  move(delta: number): void {
    const count = this.rows().length;
    this.selectRow((this.row + delta + count) % count);
    this.chip = this.slotOf(this.row);
    this.message = undefined;
    this.deps.changed();
  }

  /** ←→: another chip of the row. */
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

  /**
   * A click or a hover: that chip of that row, named by its target (a row drawn before the commands
   * came is still the same row; what the last key did stays said while it is the same chip).
   */
  select(target: KeyTarget, chip: number): void {
    const at = this.rowOf(target);
    const to = at >= 0 ? Math.min(this.slotOf(at), Math.max(0, chip)) : 0;
    if (at < 0) {
      // not a row any more: nothing to select
    } else if (at !== this.row || to !== this.chip) {
      this.selectRow(at);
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
      const rest = this.deps.keymap().ownKeys(row.target).filter((key) => key !== chip.key);
      await this.save({ [`${KEY_SETTING}${row.target}`]: rest.length > 0 ? rest : undefined }, { level: "info", text: `${hintOf(chip.key)} removed from ${row.label}` });
      // a command not in this session goes with its last key: the row now where it was
      this.selectRow(this.row);
      this.chip = Math.min(this.chip, this.slotOf(this.row));
    } else if (chip.kind === "default") {
      this.say({ level: "info", text: "a default stays: another action's own key takes it" });
    } else {
      this.say(undefined); // the slot holds no key
    }
    this.deps.changed();
  }

  /** A × on a chip: that own key of that row goes, wherever the rows stand now. */
  async removeKey(target: KeyTarget, key: string): Promise<void> {
    const at = this.rowOf(target);
    const chip = at >= 0 ? (this.rows()[at]?.chips.findIndex((candidate) => candidate.kind === "own" && candidate.key === key) ?? -1) : -1;
    if (chip < 0) {
      this.deps.changed(); // gone already
    } else {
      this.selectRow(at);
      this.chip = chip;
      await this.remove();
    }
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
      const target = row.target;
      if (keymap.liveKeys(target).includes(key)) {
        this.say({ level: "info", text: `${hintOf(key)} is ${row.label}'s already` });
      } else {
        const entries: Record<string, unknown> = {};
        // the key leaves the action or command that has it as its own
        const from = keymap.ownerOf(key);
        if (from !== undefined && from !== target) {
          const rest = keymap.ownKeys(from).filter((other) => other !== key);
          entries[`${KEY_SETTING}${from}`] = rest.length > 0 ? rest : undefined;
        } else {
          // nobody's own key
        }
        // an action's own default comes back as the default (struck no longer), another key is an own one
        const own = keymap.ownKeys(target);
        const index = chip.kind === "own" ? own.indexOf(chip.key) : -1;
        const ownDefault = row.kind === "action" && key === GLOBAL_ACTIONS[target as GlobalActionId].key;
        const keys = ownDefault ? own.filter((_, at) => at !== index) : index >= 0 ? own.map((other, at) => (at === index ? key : other)) : [...own, key];
        entries[`${KEY_SETTING}${target}`] = keys.length > 0 ? keys : undefined;
        // a default with this key is struck: it is this row's now
        const struck = ACTIONS.find((other) => other !== target && GLOBAL_ACTIONS[other].key === key);
        const text = from !== undefined && from !== target ? `${hintOf(key)} moved from ${targetLabel(from)} to ${row.label}` : struck !== undefined ? `${hintOf(key)}: no longer ${targetLabel(struck)}'s, now ${row.label}'s` : `${hintOf(key)}: ${row.label}`;
        await this.save(entries, { level: "info", text });
        this.chip = (row.kind === "action" ? 1 : 0) + keys.indexOf(key);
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
