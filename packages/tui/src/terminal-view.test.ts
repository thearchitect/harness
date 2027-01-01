// A task's terminal in the TUI's view: a click on it not taken over takes it over and reaches its
// program not at all; taken over, a click is the program's, in the encoding it asked for, at the
// cell under the pointer (the frame's border before the first one).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TerminalModel } from "#client/model/terminal-model.ts";
import type { MouseAction } from "#terminal/mouse.ts";
import { TerminalView } from "./terminal-view.ts";

/** What the view asks of its model, and what it sent the program. */
function fakeTerminal(): { model: TerminalModel; pointed: MouseAction[]; typed: string[] } {
  const pointed: MouseAction[] = [];
  const typed: string[] = [];
  const model = {
    mouse: true,
    scroll: () => false,
    pointer: (action: MouseAction) => {
      pointed.push(action);
      return true;
    },
    input: (data: string) => typed.push(data),
  } as unknown as TerminalModel;
  return { model, pointed, typed };
}

const theme = (): Theme => ({ fg: (_color: string, text: string) => text }) as unknown as Theme;

test("a click on a task's terminal not taken over takes it over and is not its program's; taken over, the click is the program's at its cell", () => {
  const { model, pointed, typed } = fakeTerminal();
  let captured = false;
  let taken = 0;
  const view = new TerminalView(model, theme, () => 12, () => "ctrl+/", {
    title: "t1 · reader",
    captured: () => captured,
    take: () => {
      taken += 1;
    },
  });
  const press = { type: "press", button: "left", x: 4, y: 2, shift: false, alt: false, ctrl: false } as const;

  assert.deepEqual(view.handleMouse(press as never), { handled: true });
  assert.equal(taken, 1, "taken over");
  assert.deepEqual([pointed, typed], [[], []], "the program got nothing of the click");

  captured = true;
  view.handleMouse(press as never);
  view.handleMouse({ ...press, type: "release" } as never);
  assert.equal(taken, 1);
  assert.deepEqual(pointed, [
    { kind: "down", col: 4, row: 2, button: "left", mods: { shift: false, alt: false, ctrl: false } },
    { kind: "up", col: 4, row: 2, button: "left", mods: { shift: false, alt: false, ctrl: false } },
  ]);
});
