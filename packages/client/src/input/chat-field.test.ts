// The app's chat field behaves as the TUI's editor: undo steps, history on ↑/↓, paste markers, words.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatFieldModel } from "./chat-field.ts";

/** Types `text` character by character, as a native field reports it. */
function type(field: ChatFieldModel, text: string): void {
  for (const char of text) {
    const { text: now, cursor } = field.value;
    field.typed({ text: `${now.slice(0, cursor)}${char}${now.slice(cursor)}`, cursor: cursor + char.length });
  }
}

test("undo: a word is one step, a space starts the next; a deletion is a step", () => {
  const field = new ChatFieldModel([]);
  type(field, "hello big world");
  field.backspace();
  assert.equal(field.value.text, "hello big worl");
  assert.equal(field.undo().text, "hello big world");
  assert.equal(field.undo().text, "hello big");
  assert.equal(field.undo().text, "hello");
  assert.equal(field.undo().text, "");
});

test("words: Ctrl/Alt+← and Backspace by pi-tui's words, a line break at a line's edge", () => {
  const field = new ChatFieldModel([]);
  field.set("one two.three\nfour");
  assert.equal(field.wordLeft().cursor, 14, "to the line's start");
  assert.equal(field.wordLeft().cursor, 13, "the line break before it");
  assert.equal(field.wordLeft().cursor, 8, "after the punctuation inside the word");
  assert.equal(field.deleteWordBackward().text, "one twothree\nfour", "the punctuation run");
  assert.equal(field.wordRight().cursor, 12);
  assert.equal(field.deleteWordForward().text, "one twothreefour", "the line break after the line");
});

test("history: ↑ on an empty field takes the last message, the cursor at its start; ↓ goes back to the draft", () => {
  const history: string[] = [];
  const field = new ChatFieldModel(history);
  type(field, "first");
  assert.equal(field.submit(), "first");
  type(field, "second");
  field.submit();
  type(field, "draft");
  assert.equal(field.up(), undefined, "the cursor is not at the start: the native field moves it");
  field.typed({ text: "draft", cursor: 0 });
  assert.deepEqual(field.up(), { text: "second", cursor: 0 });
  assert.deepEqual(field.up(), { text: "first", cursor: 0 });
  assert.deepEqual(field.up(), { text: "first", cursor: 0 }, "no further");
  assert.deepEqual(field.down(), { text: "second", cursor: 6 });
  assert.deepEqual(field.down(), { text: "draft", cursor: 0 });
  assert.equal(field.down(), undefined, "not browsing: the native field moves");
});

test("a large paste is a marker: taken back when sent, deleted whole, the later ones renumbered", () => {
  const field = new ChatFieldModel([]);
  const long = Array.from({ length: 11 }, (_, index) => `line ${index}`).join("\n");
  field.paste(long);
  field.paste(" and ");
  field.paste("x".repeat(1001));
  assert.equal(field.value.text, "[paste #1 +11 lines] and [paste #2 1001 chars]");
  assert.equal(field.expanded(), `${long} and ${"x".repeat(1001)}`);
  field.typed({ text: field.value.text, cursor: 20 });
  assert.equal(field.backspace().text, " and [paste #1 1001 chars]", "the marker whole, the later one renumbered");
  assert.equal(field.expanded(), ` and ${"x".repeat(1001)}`);
  field.typed({ text: field.value.text, cursor: 5 });
  assert.deepEqual(field.step(1), { text: " and [paste #1 1001 chars]", cursor: 26 }, "→ over the marker");
  assert.equal(field.submit(), `and ${"x".repeat(1001)}`);
  assert.equal(field.value.text, "");
});
