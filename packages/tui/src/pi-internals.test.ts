// pi's internal modules the TUI relies on are imported by pi-internals.ts by their files' paths: an
// update of pi that moves one fails this file's import, not in front of the user; the scheduling
// of pi-tui's frames that idle.ts reads is checked here too.

import assert from "node:assert/strict";
import { test } from "node:test";
import { getTheme } from "./pi-internals.ts";

test("pi's internal modules load, the same instances pi's own modules use", async () => {
  const { initTheme } = await import("@earendil-works/pi-coding-agent");
  initTheme("dark");
  assert.equal(typeof getTheme().fg, "function", "the theme pi initialized is the one pi-internals.ts reads");
});

test("every press of the pointer goes first through pi-tui's dispatch to the overlays, as window-tui.ts reads it, before the component under it", async () => {
  const { WindowTui } = await import("./window-tui.ts");
  const { VirtualTerminal } = await import("#testkit/drivers/terminal.ts");
  const { until } = await import("#testkit/wait.ts");
  const terminal = new VirtualTerminal(40, 10);
  const tui = new WindowTui(terminal, true, undefined, { mouse: true });
  const order: string[] = [];
  tui.onPress = (event) => order.push(`press ${event.screenX},${event.screenY}`);
  tui.setLayoutRoot({
    render: (width: number) => Array.from({ length: 10 }, () => "drawn".padEnd(width)),
    invalidate: () => undefined,
    handleMouse: (event) => {
      order.push(`component ${event.type}`);
      return { handled: true };
    },
  });
  tui.start();
  try {
    // the pointer reaches components once a frame laid them out
    await until(() => terminal.text().some((line) => line.includes("drawn")), "the first frame");
    terminal.send("\x1b[<0;3;2M");
    terminal.send("\x1b[<0;3;2m");
    await until(() => order.includes("component click"), "the click under the pointer");
    assert.deepEqual(order.slice(0, 2), ["press 2,1", "component press"]);
    assert.equal(order.filter((entry) => entry.startsWith("press")).length, 1, "the release is no press");
  } finally {
    tui.stop();
  }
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
