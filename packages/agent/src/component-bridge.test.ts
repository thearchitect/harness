// A component shown in several windows has one terminal: the size of the window the operator acted
// in last. Another window's size changes nothing until the operator acts there; the owner gone, the
// window that told its size last takes over. A component gets harness's keybindings (the default keys).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { HapEvent } from "#protocol/hap.ts";
import { until } from "#testkit/wait.ts";
import { ComponentBridge } from "./component-bridge.ts";

/** A bridge with one open component that writes the terminal's size; the lines it sent last. */
async function opened(clients: string[]): Promise<{ bridge: ComponentBridge; id: string; last: () => string | undefined }> {
  const events: HapEvent[] = [];
  const bridge = new ComponentBridge((event) => events.push(event), () => ({}) as Theme);
  bridge.setClients(clients);
  void bridge.custom((tui) => ({
    render: () => [`${tui.terminal.columns}x${tui.terminal.rows}`],
    invalidate: () => undefined,
  }));
  await until(() => events.some((event) => event.type === "harness_component_open"), "the component open");
  const open = events.find((event) => event.type === "harness_component_open");
  const id = open?.type === "harness_component_open" ? open.componentId : "";
  const last = (): string | undefined =>
    events
      .filter((event) => event.type === "harness_component_render")
      .map((event) => (event.type === "harness_component_render" ? event.lines[0] : undefined))
      .at(-1);
  return { bridge, id, last };
}

test("the window the operator acts in sizes the component; another's size waits until they act there", async () => {
  const { bridge, id, last } = await opened(["tui", "web"]);
  bridge.active("web");
  bridge.resize(id, 80, 20, "web");
  await until(() => last() === "80x20", "the web's size");

  // the TUI tells its size after: the web's stays
  bridge.resize(id, 121, 40, "tui");
  bridge.input(id, "x");
  await until(() => last() === "80x20" && bridge.snapshot()[0]?.lines[0] === "80x20", "drawn again, at the web's size");

  // the operator types in the TUI: its size
  bridge.active("tui");
  await until(() => last() === "121x40", "the TUI's size");
});

test("with no window acted in, the first that tells its size has the component", async () => {
  const { bridge, id, last } = await opened(["tui", "web"]);
  bridge.resize(id, 121, 40, "tui");
  bridge.resize(id, 80, 20, "web");
  await until(() => last() === "121x40", "the first size told");
});

test("the owner gone, the window that told its size last takes the component; one that draws none never does", async () => {
  const { bridge, id, last } = await opened(["tui", "web", "app"]);
  bridge.active("web");
  bridge.resize(id, 80, 20, "web");
  bridge.resize(id, 60, 30, "app");
  bridge.resize(id, 121, 40, "tui");
  await until(() => last() === "80x20", "the web's size");

  // an agent giving its subagent work draws no components: the owner stays
  bridge.active("agent");
  bridge.input(id, "x");
  await until(() => bridge.snapshot()[0]?.lines[0] === "80x20", "still the web's");

  bridge.setClients(["tui", "app"]);
  await until(() => last() === "121x40", "the TUI's: it told its size last");
});

test("a component gets harness's keybindings, with the default keys every window has", async () => {
  const bridge = new ComponentBridge(() => undefined, () => ({}) as Theme);
  bridge.setClients(["tui"]);
  let given: { getKeys(id: string): string[] } | undefined;
  void bridge.custom((_tui, _theme, keybindings) => {
    given = keybindings as typeof given;
    return { render: () => [], invalidate: () => undefined };
  });
  await until(() => given !== undefined, "the component built");
  assert.deepEqual(given?.getKeys("app.message.copy"), ["ctrl+x"]);
  assert.deepEqual(given?.getKeys("app.tools.expand"), ["ctrl+e", "alt+e"]);
});
