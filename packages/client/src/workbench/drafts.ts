// The message being written in each tab — its draft — as this window holds it against its hub
// (docs/architecture.md, Drafts). A shared tab's draft is its hub's (the workspace): one owner, and
// every device writes it on the text its change was made from (`base`); a write made on a text that
// changed meanwhile is refused (`conflict`) and never overwrites it. While the draft is open in a
// prompt editor no window writes it (`locked`): the editor's text comes from the hub when it closes.
//
// The window keeps, per tab: the text in its field (`local`), the hub's text it was made from
// (`acked`) and the write on its way. The field changes only as the operator types, or when this
// model replaces its text (`version` grows: a UI puts the text in, an undoable step): the hub's text
// when the field holds nothing of its own, the winner's after a conflict (the operator's own then one
// undo away, and told), the prompt editor's, the queue's. Nothing else touches it — no copy of the
// hub's answers to a write still on its way, no other window's text over what is typed here.

import type { Clock } from "#protocol/clock.ts";

/** A tab by its hub and session. */
export type DraftKey = { hub: string; sessionId: string };

/** How a write ended: on the hub; refused (`conflict`, `locked`: the hub's text is current again); not yet possible (`later`: the session's file is not known yet; `offline`: no hub to write it, or it went before it answered); failed (told, tried again). */
export type DraftWrite = "written" | "conflict" | "locked" | "later" | "offline" | "failed";

export type DraftsDeps = {
  /** The hub's text of a tab's draft; undefined while the tab is not among its hub's (a window's own). */
  hubText(key: DraftKey): string | undefined;
  /** Whether the tab's draft is open in a prompt editor (its hub's lock). */
  editing(key: DraftKey): boolean;
  /** Writes `text` made from `base`, always to one of the ends above, never thrown; `force`: even when it is the hub's already (a session joining the tabs). */
  write(key: DraftKey, text: string, base: string, force: boolean): Promise<DraftWrite>;
  /** The operator's own text gave way to another (`conflict`: another window's; `locked`: the prompt editor's): it is one undo away. */
  displaced(key: DraftKey, why: "conflict" | "locked"): void;
  changed(): void;
  clock: Clock;
};

/** The field's text and its version: a UI puts the text into its field when the version is not the one it put in last. */
export type DraftField = { text: string; version: number };

/** How long typing goes on before what is typed goes to the hub (and at once on leaving the tab). */
export const DRAFT_SAVE_MS = 1000;

type Entry = { key: DraftKey; local: string; acked: string; version: number; flight: Promise<void> | undefined };

const keyOf = (key: DraftKey): string => `${key.hub}/${key.sessionId}`;

export class Drafts {
  private readonly entries = new Map<string, Entry>();
  private timer: unknown;
  private readonly deps: DraftsDeps;

  constructor(deps: DraftsDeps) {
    this.deps = deps;
  }

  /** The tab's message as its field has it. */
  text(key: DraftKey): string {
    return this.entries.get(keyOf(key))?.local ?? this.deps.hubText(key) ?? "";
  }

  /** The tab is shown: its field's text is held against its hub's from now on. */
  hold(key: DraftKey): void {
    this.entry(key);
  }

  /** What the tab's field shows, and the version of it. */
  field(key: DraftKey): DraftField {
    return { text: this.text(key), version: this.entries.get(keyOf(key))?.version ?? 0 };
  }

  /** Whether the tab's draft is open in a prompt editor: its field takes no typing then. */
  locked(key: DraftKey): boolean {
    return this.deps.editing(key);
  }

  /** The operator typed: the field's text now (it goes to the hub within DRAFT_SAVE_MS). */
  typed(key: DraftKey, text: string): void {
    const entry = this.entry(key);
    if (text === entry.local) {
      return; // as it is (the field took the model's own text)
    } else if (this.deps.editing(key)) {
      entry.version += 1; // its prompt editor has it: the field shows the text it had
      this.deps.changed();
    } else {
      entry.local = text;
      this.schedule();
    }
  }

  /** The field's text replaced by this window (the queue, a prefill, a file's mention, a voice message): an undoable step in the field. */
  replace(key: DraftKey, text: string): void {
    const entry = this.entry(key);
    if (text === entry.local) {
      return; // as it is
    } else {
      entry.local = text;
      entry.version += 1;
      this.schedule();
      this.deps.changed();
    }
  }

  /** The prompt editor of a window's own session closed with `text` (a shared tab's comes from its hub). */
  editorClosed(key: DraftKey, text: string): void {
    if (this.deps.hubText(key) === undefined) {
      this.replace(key, text);
    } else {
      // the hub wrote it: its workspace brings it (hubChanged)
    }
  }

  /**
   * The hub's drafts changed (another device, a prompt editor, a reconnection): a field with nothing
   * of its own takes the hub's text; one with its own text writes it, on the text it was made from.
   */
  hubChanged(): void {
    for (const entry of this.entries.values()) {
      const hub = this.deps.hubText(entry.key);
      if (hub === undefined || entry.flight !== undefined) {
        // a window's own tab, or a write on its way: its answer decides
      } else if (hub === entry.acked) {
        if (entry.local !== entry.acked) {
          this.schedule(); // typed, not on the hub yet (or a write that failed: again)
        } else {
          // as the hub has it
        }
      } else if (entry.local === hub) {
        entry.acked = hub; // the same text came from both
      } else if (entry.local === entry.acked) {
        entry.local = hub;
        entry.acked = hub;
        entry.version += 1;
        this.deps.changed();
      } else {
        this.schedule(); // typed here and there: the write finds out whose came first
      }
    }
  }

  /** What is typed goes to the hub now: every tab's, or one tab's (`force`: written even when it is the hub's already). */
  async flush(key?: DraftKey, force = false): Promise<void> {
    if (key === undefined) {
      if (this.timer !== undefined) {
        this.deps.clock.clearTimeout(this.timer);
        this.timer = undefined;
      } else {
        // no write due
      }
      await Promise.all([...this.entries.values()].map((entry) => this.write(entry, false)));
    } else {
      await this.write(this.entry(key), force);
    }
  }

  /** A tab closed or replaced: nothing of its draft stays here. */
  forget(key: DraftKey): void {
    this.entries.delete(keyOf(key));
  }

  private entry(key: DraftKey): Entry {
    const known = this.entries.get(keyOf(key));
    if (known !== undefined) {
      return known;
    } else {
      const hub = this.deps.hubText(key) ?? "";
      const made: Entry = { key: { hub: key.hub, sessionId: key.sessionId }, local: hub, acked: hub, version: 0, flight: undefined };
      this.entries.set(keyOf(key), made);
      return made;
    }
  }

  private schedule(): void {
    if (this.timer === undefined) {
      this.timer = this.deps.clock.setTimeout(() => {
        this.timer = undefined;
        void this.flush();
      }, DRAFT_SAVE_MS);
    } else {
      // a write is due already
    }
  }

  /** One tab's text to its hub, one write at a time; what is typed meanwhile goes after it. */
  private async write(entry: Entry, force: boolean): Promise<void> {
    if (entry.flight !== undefined) {
      await entry.flight;
      await this.write(entry, force);
    } else if (!force && entry.local === entry.acked) {
      return; // nothing of its own
    } else if (this.entries.get(keyOf(entry.key)) !== entry) {
      return; // forgotten meanwhile
    } else {
      const text = entry.local;
      const base = entry.acked;
      entry.flight = this.deps.write(entry.key, text, base, force).then((result) => this.settle(entry, text, result));
      try {
        await entry.flight;
      } finally {
        entry.flight = undefined;
      }
      if (entry.local !== text) {
        this.schedule(); // typed while it was written
      } else {
        // all of it on the hub; or a write the hub could not take yet, written again when the hub changes (hubChanged), never by a timer of its own
      }
    }
  }

  private settle(entry: Entry, text: string, result: DraftWrite): void {
    switch (result) {
      case "written":
        entry.acked = text;
        break;
      case "conflict":
      case "locked": {
        // the hub's text is current again (the deps read it): it wins, the operator's own is one undo away
        const hub = this.deps.hubText(entry.key) ?? "";
        const displaced = entry.local !== hub;
        entry.local = hub;
        entry.acked = hub;
        entry.version += 1;
        if (displaced) {
          this.deps.displaced(entry.key, result);
        } else {
          // the same text won
        }
        this.deps.changed();
        break;
      }
      case "later":
      case "offline":
      case "failed":
        // kept as typed: written when the session's file is known, or the hub is back (hubChanged)
        break;
      default:
        throw new Error(`unknown draft write: ${String(result satisfies never)}`);
    }
  }
}
