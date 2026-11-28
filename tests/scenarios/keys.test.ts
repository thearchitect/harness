// The keys are the client's own: an override in its settings (`keys.tabs.new: "t"`) moves an action
// to another key, with Ctrl and with Alt, in the TUI and the web alike; its old key does nothing
// any more. No file of the agent library's keys is read.

import assert from "node:assert/strict";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

export const scenario = defineScenario({
  name: "keys",
  clients: { tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "a session in both clients",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "here" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("here"), 30_000);
      },
    },
    {
      name: "the TUI: Alt+T starts a new session, Alt+N does nothing; the panel lists Ctrl/Alt+T",
      async run({ clients: { tui } }) {
        await tui.client.ui.set("keys.tabs.new", "t");
        await tui.settle();
        await tui.press("\x1bn");
        assert.notEqual(tui.screen().input, "newSession", "its old key does nothing");
        await tui.press("\x1bt");
        await tui.waitForText(() => tui.screen().input === "newSession");
        await tui.press("\x1b");
        assert.ok(
          tui.workbench.keymap().actionList().some((action) => action.id === "tabs.new" && action.keys === "Ctrl/Alt+T"),
          "the panel's actions show the key that acts",
        );
      },
    },
    {
      name: "the web: the same override in its store at the hub moves the key there too",
      async run({ stand, clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          // this machine's web-app window: the hub keeps its store as `local`
          const hub = await stand.connect();
          const { revision } = await hub.request("client_state_get", { file: "settings" });
          await hub.request("client_state_set", { file: "settings", value: { "keys.tabs.new": "t" }, ifRevision: revision });
          await web.page.reload();
          await web.waitForScreen((screen) => screen.input === "editor" && screen.tabs.length > 0);
          await web.key("alt+n");
          // two frames drawn after the key: what it did shows by then
          await web.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          assert.equal((await web.screen()).input, "editor", "its old key does nothing");
          await web.key("alt+t");
          await web.waitForScreen((screen) => screen.input === "newSession");
        }
      },
    },
  ],
});

runScenario(scenario);
