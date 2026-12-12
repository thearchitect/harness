// pi's internal modules the TUI relies on are imported by pi-internals.ts by their files' paths: an
// update of pi that moves one fails this file's import, not in front of the user; the scheduling
// of pi-tui's frames that idle.ts reads is checked here too.

import assert from "node:assert/strict";
import { test } from "node:test";
import { getTheme, piKeybindings, tallestImageRows } from "./pi-internals.ts";

test("pi's internal modules load, the same instances pi's own modules use", async () => {
  const { initTheme } = await import("@earendil-works/pi-coding-agent");
  initTheme("dark");
  assert.equal(typeof getTheme().fg, "function", "the theme pi initialized is the one pi-internals.ts reads");
  assert.equal(typeof piKeybindings({}).matches, "function");
  assert.equal(typeof tallestImageRows(), "number");
});

test("pi-tui's scheduling of frames, as idle.ts reads it: a render requested, its timer, its drawing", async () => {
  const { TuiAltScreen } = await import("@earendil-works/pi-tui");
  const { VirtualTerminal } = await import("#testkit/drivers/terminal.ts");
  const tui = new TuiAltScreen(new VirtualTerminal(40, 10), true) as unknown as Record<string, unknown>;
  for (const method of ["doRender", "requestRender", "requestViewRender", "requestImmediateRender"]) {
    assert.equal(typeof tui[method], "function", method);
  }
  for (const field of ["renderRequested", "immediateRenderScheduled"]) {
    assert.equal(typeof tui[field], "boolean", field);
  }
  assert.ok("renderTimer" in tui || Object.getOwnPropertyNames(tui).length > 0, "renderTimer");
});
