// The words the app's field moves and deletes by are pi-tui's (the TUI editor's): the same cursor
// on the same inputs, Latin, Cyrillic, punctuation, spaces; a paste marker counts as one.

import assert from "node:assert/strict";
import { test } from "node:test";
import { findWordBackward as piBackward, findWordForward as piForward } from "@earendil-works/pi-tui/dist/word-navigation.js";
import { findWordBackward, findWordForward } from "./words.ts";

const TEXTS = ["hello world", "привет, мир!", "a.b.c(d)  e", "  spaced   out  ", "path/to/file.ts:12", "foo_bar-baz qux", "émigré café's", ""];

test("the same cursor as pi-tui's, both ways, from every position", () => {
  for (const text of TEXTS) {
    for (let cursor = 0; cursor <= text.length; cursor += 1) {
      assert.equal(findWordBackward(text, cursor), piBackward(text, cursor), `back ${JSON.stringify(text)} @${cursor}`);
      assert.equal(findWordForward(text, cursor), piForward(text, cursor), `forward ${JSON.stringify(text)} @${cursor}`);
    }
  }
});

test("a paste marker is one segment", () => {
  const marker = /\[paste #\d+(?: (?:\+\d+ lines|\d+ chars))?\]/;
  const text = "see [paste #1 +12 lines] here";
  assert.equal(findWordBackward(text, 24, marker), 4);
  assert.equal(findWordForward(text, 4, marker), 24);
});
