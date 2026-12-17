// The chat's field: the cursor keeps its lines above and below while the text has them, and comes
// to the edge at the text's ends; completion shows above the field under one titled line; a large
// paste goes in as the path of the file it was kept in, a small one as text; while the draft is in a
// prompt editor the field takes no typing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CURSOR_MARKER, type TUI } from "@earendil-works/pi-tui";
import { ChatEditor, type ChatEditorOptions } from "./chat-editor.ts";

/** A terminal of 20 rows: the field shows at most 6 lines (30%). */
function editor(scrollOff: number, options: Partial<ChatEditorOptions> = {}): ChatEditor {
  const tui = { terminal: { rows: 20, columns: 40 }, requestRender: () => undefined } as unknown as TUI;
  const plain = (text: string): string => text;
  const field = new ChatEditor(
    tui,
    { borderColor: plain, selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain } },
    { border: plain, dim: plain, scrollOff: () => scrollOff, submit: () => undefined, locked: () => false, typedLocked: () => undefined, pasteFile: async () => "/kept/pasted.txt", pasteFailed: (error) => assert.fail(String(error)), ...options },
  );
  field.focused = true;
  return field;
}

/** The text lines shown (between the field's two lines), the cursor's one marked. */
function shown(field: ChatEditor): string[] {
  const lines = field.render(40);
  const plain = (line: string): string =>
    line
      .replace(CURSOR_MARKER, "")
      .replace(/\x1b_pi:[^\x07]*\x07/g, "")
      .replace(/\x1b\[[0-9;]*m/g, "")
      .trim();
  return lines.slice(1, -1).map((line) => (line.includes(CURSOR_MARKER) ? `>${plain(line)}` : plain(line)));
}

test("the cursor keeps two lines above and below while the text has them; at its ends it comes to the edge", () => {
  const field = editor(2);
  field.setText(Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n"));
  // at the end: the last six lines, the cursor on the last
  assert.deepEqual(shown(field).at(-1), ">line 19");
  // up three: the window stays (the cursor on its 3rd line from the bottom)
  for (let step = 0; step < 2; step += 1) field.handleInput("\x1b[A");
  assert.deepEqual(shown(field), ["line 14", "line 15", "line 16", ">line 17", "line 18", "line 19"]);
  // up one more: two lines stay below the cursor, the window follows
  field.handleInput("\x1b[A");
  assert.deepEqual(shown(field), ["line 14", "line 15", ">line 16", "line 17", "line 18", "line 19"], "two lines below the cursor, the window still");
  field.handleInput("\x1b[A");
  field.handleInput("\x1b[A");
  assert.deepEqual(shown(field), ["line 12", "line 13", ">line 14", "line 15", "line 16", "line 17"], "two lines above: the window follows");
  // up to the first line: the cursor at the top edge
  for (let step = 0; step < 15; step += 1) field.handleInput("\x1b[A");
  assert.equal(shown(field)[0], ">line 0");
});

test("a large bracketed paste, even in parts, is kept as a file: its path goes in with pi's spaces; a small one goes in as text; never a [paste #N] marker", async () => {
  const kept: string[] = [];
  let keptPath = (): void => undefined;
  const pathKept = new Promise<void>((resolve) => (keptPath = resolve));
  const field = editor(2, {
    pasteFile: async (text) => {
      kept.push(text);
      queueMicrotask(keptPath);
      return "/kept/pasted.txt";
    },
  });
  field.handleInput("see");
  const large = Array.from({ length: 11 }, (_, index) => `line ${index}`).join("\r\n");
  field.handleInput(`\x1b[200~${large.slice(0, 20)}`);
  field.handleInput(`${large.slice(20)}\x1b[201~`);
  await pathKept;
  assert.deepEqual(kept, [large.replace(/\r\n/g, "\n")]);
  assert.equal(field.getText(), "see /kept/pasted.txt");
  field.handleInput("\x1b[200~ and a small one\x1b[201~!");
  assert.equal(field.getText(), "see /kept/pasted.txt and a small one!", "a small paste as text, what came after it typed");
  assert.ok(!field.getText().includes("[paste #"));
});

test("while the draft is in a prompt editor the field takes no typing and no paste, and says so", () => {
  const told: string[] = [];
  const field = editor(2, { locked: () => true, typedLocked: () => told.push("typed"), pasteFile: async () => assert.fail("no paste kept") });
  field.handleInput("x");
  field.handleInput("\x1b[200~pasted\x1b[201~");
  assert.equal(field.getText(), "");
  assert.deepEqual(told, ["typed", "typed"]);
});
