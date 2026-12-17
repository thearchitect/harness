// The app's chat field as the TUI's editor behaves (pi-tui's Editor in tui/chat-editor.ts), on the
// text and cursor of a native field: words by pi-tui's navigation (words.ts), undo by its snapshots
// (typed words coalesce, a space starts a new one; deletions, new lines, pastes and history each
// one), the history of the tab's sent messages on ↑/↓ by its rules. The field's text is the whole
// message: a large paste goes to the session as a file, its path inserted here (paste.ts).
// The native field keeps typing (IME, the system keyboard); the component hands every change here.

import { pastedText } from "./paste.ts";
import { findWordBackward, findWordForward } from "./words.ts";

/** The field's text and where its cursor is (an offset in the text). */
export type FieldValue = { text: string; cursor: number };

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
  private readonly undoStack: FieldValue[] = [];
  private lastAction: "type-word" | undefined;

  constructor(history: string[]) {
    this.history = history;
  }

  get browsingHistory(): boolean {
    return this.historyIndex > -1;
  }

  private snapshot(): void {
    this.undoStack.push({ ...this.value });
  }

  private exitHistory(): void {
    this.historyIndex = -1;
    this.historyDraft = undefined;
  }

  /** Text put in from elsewhere (a draft from the hub, a prefill): undoable when it differs. */
  set(text: string): FieldValue {
    this.lastAction = undefined;
    this.exitHistory();
    if (text !== this.value.text) {
      this.snapshot();
    } else {
      // the same text
    }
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

  /** Text pasted (a small one: a large one is a file, paste.ts), cleaned as pi-tui's editor cleans it. */
  paste(pasted: string): FieldValue {
    this.exitHistory();
    let text = pastedText(pasted)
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
    return this.edit(this.value.cursor, this.value.cursor, text);
  }

  /** Text put in at the cursor as it is (a kept paste's path): one step. */
  insert(text: string): FieldValue {
    return this.edit(this.value.cursor, this.value.cursor, text);
  }

  /** Backspace: a grapheme, or the line break before the line. */
  backspace(): FieldValue {
    const { text, cursor } = this.value;
    if (cursor === 0) {
      return this.value;
    } else {
      const last = [...graphemes.segment(text.slice(0, cursor))].at(-1)?.segment ?? text.slice(cursor - 1, cursor);
      return this.edit(cursor - last.length, cursor, "");
    }
  }

  /** Delete: a grapheme, or the line break after the line. */
  deleteForward(): FieldValue {
    const { text, cursor } = this.value;
    if (cursor >= text.length) {
      return this.value;
    } else {
      const next = [...graphemes.segment(text.slice(cursor))][0]?.segment ?? text.slice(cursor, cursor + 1);
      return this.edit(cursor, cursor + next.length, "");
    }
  }

  /** A word back (Ctrl/Alt+Backspace); at a line's start the line break. */
  deleteWordBackward(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return cursor === line.start ? this.backspace() : this.edit(line.start + findWordBackward(text.slice(line.start, line.end), cursor - line.start), cursor, "");
  }

  /** A word on (Ctrl/Alt+Delete); at a line's end the line break. */
  deleteWordForward(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return cursor === line.end ? this.deleteForward() : this.edit(cursor, line.start + findWordForward(text.slice(line.start, line.end), cursor - line.start), "");
  }

  /** The cursor a word back (Ctrl/Alt+←); at a line's start to the line before's end. */
  wordLeft(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return this.move(cursor === line.start ? Math.max(0, cursor - 1) : line.start + findWordBackward(text.slice(line.start, line.end), cursor - line.start));
  }

  /** The cursor a word on (Ctrl/Alt+→); at a line's end to the next line's start. */
  wordRight(): FieldValue {
    const { text, cursor } = this.value;
    const line = lineOf(text, cursor);
    return this.move(cursor === line.end ? Math.min(text.length, cursor + 1) : line.start + findWordForward(text.slice(line.start, line.end), cursor - line.start));
  }

  /** Ctrl/Alt+Z: the field as it was before the last step. */
  undo(): FieldValue {
    const last = this.undoStack.pop();
    this.exitHistory();
    this.lastAction = undefined;
    if (last !== undefined) {
      this.value = last;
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

  /** The message to send; the field empties, the history keeps it. */
  submit(): string {
    const sent = this.value.text.trim();
    if (sent !== "" && this.history[0] !== sent) {
      this.history.unshift(sent);
      this.history.length = Math.min(this.history.length, HISTORY_LIMIT);
    } else {
      // empty, or the same as the last one
    }
    this.value = { text: "", cursor: 0 };
    this.undoStack.length = 0;
    this.lastAction = undefined;
    this.exitHistory();
    return sent;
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
}
