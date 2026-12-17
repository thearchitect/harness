// The app's chat field behaves as the TUI's editor: undo steps, history on ↑/↓, pastes, words.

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

test("a paste goes in as text, its line ends as \\n, one undo step; a kept paste's path goes in where the cursor is; the text is the message", () => {
  const field = new ChatFieldModel([]);
  field.paste("one\r\ntwo");
  assert.equal(field.value.text, "one\ntwo");
  field.insert(" /kept/pasted.txt");
  assert.equal(field.value.text, "one\ntwo /kept/pasted.txt");
  assert.equal(field.undo().text, "one\ntwo");
  assert.equal(field.undo().text, "");
  field.set("the whole message");
  assert.equal(field.submit(), "the whole message");
  assert.equal(field.value.text, "");
});
