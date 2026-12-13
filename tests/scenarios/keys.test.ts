// The keys are the client's own: an action's own keys in its settings (`keys.tabs.new: ["t"]`) act
// with Ctrl and with Alt beside its default, in the TUI and the web alike; another action's own key
// that is a default takes it (/cfg:keys sets them). No file of the agent library's keys is read.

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
      name: "PgUp/PgDn turn the transcript's pages from the field, in the TUI and the web; the message stays as typed",
      async run({ stand, clients: { tui, web } }) {
        stand.script([{ text: Array.from({ length: 120 }, (_, index) => `line ${index}`).join("\n\n") }]);
        await tui.type("a long answer");
        await tui.submit();
        await tui.waitForText((text) => text.includes("line 119"), 30_000);
        await tui.type("kept");
        await tui.press("\x1b[5~");
        await tui.waitForText((text) => !text.includes("line 119"));
        assert.equal(tui.app.editorText(), "kept");
        await tui.press("\x1b[6~");
        await tui.press("\x1b[6~");
        await tui.waitForText((text) => text.includes("line 119"));

        // Ctrl+Home: the beginning (the help of the new session), Ctrl+End: the end again; the message stays
        await tui.press("\x1b[1;5H");
        await tui.waitForText((text) => text.includes("New session") && !text.includes("line 119"));
        await tui.press("\x1b[1;5F");
        await tui.waitForText((text) => text.includes("line 119"));
        assert.equal(tui.app.editorText(), "kept");

        // Ctrl+C clears nothing, Alt+7 is no tab's key
        const active = tui.screen().active;
        await tui.press("\x03");
        await tui.press("\x1b7");
        await tui.settle();
        assert.equal(tui.app.editorText(), "kept", "Ctrl+C leaves the message");
        assert.equal(tui.screen().active, active, "Alt+7 changes no tab");
        await tui.type("\x7f".repeat("kept".length));
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          // the web opened on a new session's folder before the TUI's session had its message: the tab now
          await web.waitForScreen((screen) => screen.tabs.length > 0, 30_000);
          await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
          await web.waitForText((text) => text.includes("line 119"), 30_000);
          const field = web.page.getByRole("textbox", { name: "Message" });
          await field.fill("kept");
          const offset = (): Promise<number> => web.page.getByLabel("transcript").evaluate((element) => element.scrollTop);
          // the transcript scrolled toward its end first (its rows measured): a page up has somewhere to go
          await web.page.waitForFunction(() => (document.querySelector('[aria-label="transcript"]')?.scrollTop ?? 0) > 0);
          const before = await offset();
          await field.press("PageUp");
          await web.page.waitForFunction((at) => (document.querySelector('[aria-label="transcript"]')?.scrollTop ?? at) < at, before);
          assert.equal(await field.inputValue(), "kept");
          // Ctrl+Home: the beginning (what the session loaded, its first entry, in sight); Ctrl+End: the end again
          await field.press("Control+Home");
          await web.page.waitForFunction(() => {
            const list = document.querySelector('[aria-label="transcript"]')?.getBoundingClientRect();
            const first = document.querySelector('[aria-label="commands"]')?.getBoundingClientRect();
            return list !== undefined && first !== undefined && first.top >= list.top - 1 && first.top < list.bottom;
          });
          await field.press("Control+End");
          // at its end, as the list itself tells it (its padding short of the last pixel)
          await web.page.waitForFunction(() => {
            const list = document.querySelector('[aria-label="transcript"]');
            return list !== null && list.scrollTop + list.clientHeight >= list.scrollHeight - 24;
          });
          assert.equal(await field.inputValue(), "kept");
          await field.fill("");
        }
      },
    },
    {
      name: "the TUI: Alt+T starts a new session; Alt+N, taken by the search's own key, searches; the keys' list shows the keys that act",
      async run({ clients: { tui } }) {
        await tui.client.ui.setMany({ "keys.tabs.new": ["t"], "keys.transcript.search": ["n"] });
        await tui.settle();
        await tui.press("\x1bt");
        await tui.waitForText(() => tui.screen().input === "newSession");
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().input === "editor");
        await tui.press("\x1bn");
        await tui.waitForText(() => tui.screen().input === "search");
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().input === "editor");
        const rows = tui.workbench.keymap().keyList();
        assert.ok(rows.some((row) => row.id === "tabs.new" && row.label === "Ctrl+T"), "its default taken: its own key");
        assert.ok(rows.some((row) => row.id === "transcript.search" && row.label === "Ctrl+F Ctrl+N"), "its default and its own");
        await tui.client.ui.setMany({ "keys.tabs.new": undefined, "keys.transcript.search": undefined });
      },
    },
    {
      name: "the web: the same keys in its store at the hub act there too",
      async run({ stand, clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          // this machine's `harness app` window: the hub keeps its store as `local`
          const hub = await stand.connect();
          const { revision } = await hub.request("client_state_get", { file: "settings" });
          await hub.request("client_state_set", { file: "settings", value: { version: 2, "keys.tabs.new": ["t"], "keys.transcript.search": ["n"] }, ifRevision: revision });
          await web.page.reload();
          await web.waitForScreen((screen) => screen.input === "editor" && screen.tabs.length > 0);
          await web.key("alt+n");
          await web.waitForScreen((screen) => screen.input === "search");
          // the dialog's Esc is its field's (as search.test presses it): the field, once it is there
          await web.page.getByRole("textbox", { name: "Search the session" }).press("Escape");
          await web.waitForScreen((screen) => screen.input === "editor");
          await web.key("alt+t");
          await web.waitForScreen((screen) => screen.input === "newSession");
        }
      },
    },
  ],
});

runScenario(scenario);
