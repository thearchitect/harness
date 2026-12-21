// The secret dialog's model in the TUI: the value never drawn; Enter in the value saves; the
// options and the comment as a gate's — No needs a comment, Stop and Esc in the options stop, a
// short value is refused with its reason; every description field shown.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TUI } from "@earendil-works/pi-tui";
import type { SecretAnswer } from "#protocol/interactions.ts";
import { SecretDialog } from "./secret.ts";

const plain = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
const tui = { requestRender: () => undefined, terminal: { rows: 40, columns: 100 } } as unknown as TUI;
const payload = { name: "TOKEN", what: "a token", purpose: "to push", source: "the settings page", kept: "this session's memory", replaces: false };

const ENTER = "\r";
const ESC = "\x1b";
const TAB = "\t";
const DOWN = "\x1b[B";
const CTRL_ENTER = "\x1b[13;5u";

function dialog(): { made: SecretDialog; answers: SecretAnswer[]; text: () => string } {
  const answers: SecretAnswer[] = [];
  const made = new SecretDialog(tui, plain, payload, (answer) => answers.push(answer));
  made.focused = true;
  return { made, answers, text: () => made.render(100).join("\n") };
}

test("the value is never drawn, typed or pasted; Enter in it saves; every field of the description shows", () => {
  const { made, answers, text } = dialog();
  for (const key of "s3cr") made.handleInput(key);
  made.handleInput("\x1b[200~et-pasted\x1b[201~");
  const rendered = made.render(80);
  assert.equal(rendered.join("\n").includes("s3cr"), false);
  assert.equal(rendered.join("\n").includes("pasted"), false);
  assert.equal(rendered.join("\n").split("•").length - 1, "s3cret-pasted".length);
  assert.ok(rendered.every((line) => visibleWidth(line) <= 80));
  for (const shown of ["What: a token", "For: to push", "Where to get it: the settings page", "Kept: this session's memory", "$TOKEN"]) {
    assert.ok(text().includes(shown), shown);
  }
  made.handleInput(ENTER);
  assert.deepEqual(answers, [{ value: "s3cret-pasted" }]);
});

test("a short value is refused with its reason and nothing is sent", () => {
  const { made, answers, text } = dialog();
  made.handleInput("ab");
  made.handleInput(ENTER);
  assert.deepEqual(answers, []);
  assert.match(text(), /at least 4 characters/);
});

test("Save with a comment: the value and the comment, sent by ctrl+enter from the comment", () => {
  const { made, answers } = dialog();
  for (const key of "value") made.handleInput(key);
  made.handleInput(TAB); // → options, Save chosen
  made.handleInput("k"); // typing jumps into the comment
  for (const key of "eep it") made.handleInput(key);
  made.handleInput(CTRL_ENTER);
  assert.deepEqual(answers, [{ value: "value", comment: "keep it" }]);
});

test("No needs a comment; with one, no value goes and the comment does", () => {
  const { made, answers, text } = dialog();
  for (const key of "value") made.handleInput(key);
  made.handleInput(ESC); // → options
  made.handleInput(DOWN); // No (why?)
  made.handleInput(ENTER);
  assert.deepEqual(answers, []);
  assert.match(text(), /No \(why\?\) requires a comment/);
  for (const key of "use the env") made.handleInput(key);
  made.handleInput(CTRL_ENTER);
  assert.deepEqual(answers, [{ cancelled: true, comment: "use the env" }]);
});

test("Stop: the chosen option or Esc in the options, a comment kept", () => {
  const stopped = dialog();
  stopped.made.handleInput(ESC); // value → options
  stopped.made.handleInput(DOWN);
  stopped.made.handleInput(DOWN); // Stop
  stopped.made.handleInput(ENTER);
  assert.deepEqual(stopped.answers, [{ cancelled: true, stop: true }]);

  const escaped = dialog();
  escaped.made.handleInput(TAB); // → options
  escaped.made.handleInput(TAB); // → comment
  for (const key of "not now") escaped.made.handleInput(key);
  escaped.made.handleInput(ESC); // → options
  escaped.made.handleInput(ESC); // = Stop
  assert.deepEqual(escaped.answers, [{ cancelled: true, stop: true, comment: "not now" }]);
});
