// The app's chat field as the TUI's editor behaves (pi-tui's Editor in tui/chat-editor.ts), on the
// text and cursor of a native field: words by pi-tui's navigation (words.ts), undo by its snapshots
// (typed words coalesce, a space starts a new one; deletions, new lines, pastes and history each
// one), the history of the tab's sent messages on ↑/↓ by its rules, a large paste folded into
// `[paste #N +M lines]` / `[paste #N C chars]` taken back whole when sent, deleted whole, renumbered.
// The native field keeps typing (IME, the system keyboard); the component hands every change here.

import { findWordBackward, findWordForward } from "./words.ts";

/** The field's text and where its cursor is (an offset in the text). */
export type FieldValue = { text: string; cursor: number };

type Snapshot = { value: FieldValue; pastes: [number, string][]; counter: number };

const MARKER = /\[paste #(\d+)( (?:\+\d+ lines|\d+ chars))?\]/;
const MARKER_ALL = new RegExp(MARKER.source, "g");
const MARKER_BEFORE = new RegExp(`${MARKER.source}$`);
const MARKER_AFTER = new RegExp(`^${MARKER.source}`);

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** pi-tui's limit of the history it keeps. */
const HISTORY_LIMIT = 100;

/** The line and column of an offset; a line's start and end offsets. */
function lineOf(text: string, cursor: number): { start: number; end: number; index: number; last: boolean } {
  const start = text.lastIndexOf("\n", cursor - 1) + 1;
  const newline = text.indexOf("\n", cursor);
  const end = newline === -1 ? text.length : newline;
  return { start, end, index: text.slice(0, start).split("\n").length - 1, last: newline === -1 };
}

export class ChatFieldModel {
  value: FieldValue = { text: "", cursor: 0 };
  /** The tab's sent messages, newest first (shared with the tab's other fields, as its editor's are). */
  private readonly history: string[];
  private historyIndex = -1;
  private historyDraft: FieldValue | undefined;
  private readonly undoStack: Snapshot[] = [];
  private lastAction: "type-word" | undefined;
  private pastes = new Map<number, string>();
  private counter = 0;

  constructor(history: string[]) {
    this.history = history;
  }

  get browsingHistory(): boolean {
    return this.historyIndex > -1;
  }

  private snapshot(): void {
    this.undoStack.push({ value: { ...this.value }, pastes: [...this.pastes], counter: this.counter });
  }

  private exitHistory(): void {
    this.historyIndex = -1;
    this.historyDraft = undefined;
  }

  /** Text put in from elsewhere (a draft from the hub, a prefill): undoable when it differs; pastes forgotten. */
  set(text: string): FieldValue {
    this.lastAction = undefined;
    this.exitHistory();
    if (text !== this.value.text) {
      this.snapshot();
    } else {
      // the same text
    }
    this.pastes.clear();
    this.counter = 0;
    this.value = { text, cursor: text.length };
    return this.value;
  }

  /** What the native field did with typing: one word one undo step, a space a step of its own. */
  typed(next: FieldValue): FieldValue {
    const before = this.value;
    const grew = next.text.length - before.text.length;
    const inserted = grew > 0 && next.text.slice(0, before.cursor) === before.text.slice(0, before.cursor) && next.text.slice(before.cursor + grew) === before.text.slice(before.cursor) ? next.text.slice(before.cursor, before.cursor + grew) : undefined;
    this.exitHistory();
    if (inserted !== undefined && [...graphemes.segment(inserted)].length === 1) {
      if (/\s/.test(inserted) || this.lastAction !== "type-word") {
        this.snapshot();
      } else {
        // the word goes on
      }
      this.lastAction = "type-word";
    } else if (next.text !== before.text) {
      this.snapshot(); // a change of its own (a composition, a cut, a system edit)
      this.lastAction = undefined;
    } else {
      // the cursor moved
    }
    this.value = next;
    return this.value;
  }

  /** A new line at the cursor (Enter). */
  newline(): FieldValue {
    return this.edit(this.value.cursor, this.value.cursor, "\n");
  }

  /** Text pasted: cleaned, folded into a marker when large (over 10 lines or 1000 characters). */
  paste(pasted: string): FieldValue {
    this.exitHistory();
    let text = pasted
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/\t/g, "    ")
      .split("")
      .filter((char) => char === "\n" || char.charCodeAt(0) >= 32)
      .join("");
    // a path pasted after a word gets its space
    if (/^[/~.]/.test(text) && /\w/.test(this.value.text[this.value.cursor - 1] ?? "")) {
      text = ` ${text}`;
    } else {
      // nothing to separate
    }
    const lines = text.split("\n");
    if (lines.length > 10 || text.length > 1000) {
      this.counter += 1;
      this.pastes.set(this.counter, text);
      return this.edit(this.value.cursor, this.value.cursor, lines.length > 10 ? `[paste #${this.counter} +${lines.length} lines]` : `[paste #${this.counter} ${text.length} chars]`);
    } else {
      return this.edit(this.value.cursor, this.value.cursor, text);
    }
  }

  /** Backspace: a grapheme, a paste marker whole, or the line break before the line. */
  backspace(): FieldValue {
    const { text, cursor } = this.value;
    const marker = MARKER_BEFORE.exec(text.slice(0, cursor));
    if (cursor === 0) {
      return this.value;
    } else if (marker !== null && this.pastes.has(Number(marker[1]))) {
      return this.removeMarker(cursor - marker[0].length, cursor, Number(marker[1]));
    } else {
      const last = [...graphemes.segment(text.slice(0, cursor))].at(-1)?.segment ?? text.slice(cursor - 1, cursor);
      return this.edit(cursor - last.length, cursor, "");
    }
  }

  /** Delete: a grapheme, a paste marker whole, or the line break after the line. */
  deleteForward(): FieldValue {
    const { text, cursor } = this.value;
    const marker = MARKER_AFTER.exec(text.slice(cursor));
    if (cursor >= text.length) {
      return this.value;
    } else if (marker !== null && this.pastes.has(Number(marker[1]))) {
      return this.removeMarker(cursor, cursor + marker[0].length, Number(marker[1]));
    } else {
      const next = [...graphemes.segment(text.slice(cursor))][0]?.segment ?? text.slice(cursor, cursor + 1);
      return this.edit(cursor, cursor + next.length, "");
    }
  }

  /** A word back (Ctrl/Alt+Backspace); at a line's start the line break. */
  deleteWordBackward(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return cursor === line.start ? this.backspace() : this.edit(line.start + findWordBackward(text.slice(line.start, line.end), cursor - line.start, MARKER), cursor, "");
  }

  /** A word on (Ctrl/Alt+Delete); at a line's end the line break. */
  deleteWordForward(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return cursor === line.end ? this.deleteForward() : this.edit(cursor, line.start + findWordForward(text.slice(line.start, line.end), cursor - line.start, MARKER), "");
  }

  /** The cursor a word back (Ctrl/Alt+←); at a line's start to the line before's end. */
  wordLeft(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return this.move(cursor === line.start ? Math.max(0, cursor - 1) : line.start + findWordBackward(text.slice(line.start, line.end), cursor - line.start, MARKER));
  }

  /** The cursor a word on (Ctrl/Alt+→); at a line's end to the next line's start. */
  wordRight(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return this.move(cursor === line.end ? Math.min(text.length, cursor + 1) : line.start + findWordForward(text.slice(line.start, line.end), cursor - line.start, MARKER));
  }

  /** ← and →: over a paste marker whole; undefined: the native field moves by a character itself. */
  step(direction: -1 | 1): FieldValue | undefined {
    const { text, cursor } = this.value;
    const marker = direction < 0 ? MARKER_BEFORE.exec(text.slice(0, cursor)) : MARKER_AFTER.exec(text.slice(cursor));
    return marker !== null ? this.move(cursor + direction * marker[0].length) : undefined;
  }

  /** Ctrl/Alt+Z: the field as it was before the last step. */
  undo(): FieldValue {
    const last = this.undoStack.pop();
    this.exitHistory();
    this.lastAction = undefined;
    if (last !== undefined) {
      this.value = last.value;
      this.pastes = new Map(last.pastes);
      this.counter = last.counter;
    } else {
      // nothing to undo
    }
    return this.value;
  }

  /**
   * ↑: the message sent before (pi's rule: on the first line when the field is empty, the history is
   * being browsed, or the cursor is at its start). Undefined: the native field moves the cursor.
   */
  up(): FieldValue | undefined {
    const { text, cursor } = this.value;
    const first = lineOf(text, cursor).index === 0;
    return first && (text === "" || this.historyIndex > -1 || cursor === 0) ? this.browse(-1) : undefined;
  }

  /** ↓: back toward the message being written, while the history is browsed and the cursor is on the last line. */
  down(): FieldValue | undefined {
    return this.historyIndex > -1 && lineOf(this.value.text, this.value.cursor).last ? this.browse(1) : undefined;
  }

  private browse(direction: -1 | 1): FieldValue {
    this.lastAction = undefined;
    const index = this.historyIndex - direction;
    if (this.history.length === 0 || index < -1 || index >= this.history.length) {
      return this.value; // no further
    } else {
      if (this.historyIndex === -1) {
        this.snapshot();
        this.historyDraft = { ...this.value };
      } else {
        // browsing already
      }
      this.historyIndex = index;
      if (index === -1) {
        this.value = this.historyDraft ?? { text: "", cursor: 0 };
        this.historyDraft = undefined;
      } else {
        const text = this.history[index] ?? "";
        this.value = { text, cursor: direction === -1 ? 0 : text.length };
      }
      return this.value;
    }
  }

  /** A completion's choice put in (one undo step). */
  replace(next: FieldValue): FieldValue {
    this.exitHistory();
    this.lastAction = undefined;
    this.snapshot();
    this.value = next;
    return this.value;
  }

  /** The message to send: its paste markers taken back; the field empties, the history keeps it. */
  submit(): string {
    const sent = this.expanded().trim();
    if (sent !== "" && this.history[0] !== sent) {
      this.history.unshift(sent);
      this.history.length = Math.min(this.history.length, HISTORY_LIMIT);
    } else {
      // empty, or the same as the last one
    }
    this.value = { text: "", cursor: 0 };
    this.pastes.clear();
    this.counter = 0;
    this.undoStack.length = 0;
    this.lastAction = undefined;
    this.exitHistory();
    return sent;
  }

  /** The text with its paste markers taken back. */
  expanded(): string {
    return this.value.text.replace(MARKER_ALL, (marker: string, id: string) => this.pastes.get(Number(id)) ?? marker);
  }

  private move(cursor: number): FieldValue {
    this.lastAction = undefined;
    this.value = { text: this.value.text, cursor };
    return this.value;
  }

  /** One step of its own: the text between `from` and `to` replaced. */
  private edit(from: number, to: number, inserted: string): FieldValue {
    this.exitHistory();
    this.lastAction = undefined;
    this.snapshot();
    const { text } = this.value;
    this.value = { text: `${text.slice(0, from)}${inserted}${text.slice(to)}`, cursor: from + inserted.length };
    return this.value;
  }

  /** A paste marker deleted whole: its text forgotten, the later markers numbered one down. */
  private removeMarker(from: number, to: number, id: number): FieldValue {
    const next = this.edit(from, to, "");
    this.pastes.delete(id);
    this.counter -= 1;
    const renumbered = new Map<number, string>();
    for (const [key, text] of [...this.pastes].sort(([a], [b]) => a - b)) {
      renumbered.set(key > id ? key - 1 : key, text);
    }
    this.pastes = renumbered;
    const text = next.text.replace(MARKER_ALL, (marker: string, number: string, rest: string | undefined) => (Number(number) > id ? `[paste #${Number(number) - 1}${rest ?? ""}]` : marker));
    this.value = { text, cursor: next.cursor };
    return this.value;
  }
}
