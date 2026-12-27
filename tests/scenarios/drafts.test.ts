// The message being written in a shared session, on one hub and two clients (a TUI and the web app):
// the draft has one owner, its hub, and every client writes it over the text its change was made
// from (workbench/drafts.ts). What one types the other shows; a tab switched while a write travels
// keeps what was typed; of two clients typing at once the write that reached the hub first wins and
// the other's text is one undo away, told; while the prompt editor has the draft no field takes
// typing, and its text comes to both when it closes. Writes on their way are held by the test
// (holds.ts), never raced against a time.

import assert from "node:assert/strict";
import { setKittyProtocolActive } from "@earendil-works/pi-tui";
import { WebDriver } from "#testkit/drivers/web.ts";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { until } from "#testkit/wait.ts";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";

const unavailable = WebDriver.available();

/** The hub's draft of the shared session, once it is `text`. */
async function hubDraft(tui: TuiDriver, sessionId: string, text: string): Promise<void> {
  await until(async () => tabsOfEntries((await tui.client.homeRequest("workspace_get", {})).entries).find((tab) => tab.sessionId === sessionId)?.draft?.text === text, `the hub's draft is ${JSON.stringify(text)}`);
}

/** The TUI's field once it holds `text`. */
async function tuiField(tui: TuiDriver, text: string): Promise<void> {
  await until(() => tui.app.editorText() === text, `the TUI's field is ${JSON.stringify(text)}`);
}

/** Typed at the end of the web's field. */
async function webTypes(web: WebDriver, text: string): Promise<void> {
  await web.page.getByRole("textbox", { name: "Message" }).click();
  await web.page.keyboard.press("End");
  await web.keys(text);
}

/** The web's field once it holds `text`. */
async function webField(web: WebDriver, text: string): Promise<void> {
  const field = web.page.getByRole("textbox", { name: "Message" });
  await until(async () => (await field.inputValue()) === text, `the web's field is ${JSON.stringify(text)}`);
}

export const scenario = defineScenario({
  name: "drafts",
  clients: { tui: { kind: "tui", columns: 140, rows: 40 }, web: { kind: "web" } },
  steps: [
    {
      name: "one session in both clients",
      async run({ stand, clients: { tui, web }, memo }) {
        stand.script([{ text: "ok" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("ok"));
        memo.session = tui.workbench.activeTab()?.sessionId;
        if (unavailable === undefined) {
          await web.waitForScreen((screen) => screen.tabs.length > 0);
          await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
          await web.waitForText((text) => text.includes("ok"));
        } else {
          // no browser outside the bundle
        }
      },
    },
    {
      name: "what one client types the other shows",
      async run({ clients: { tui, web }, memo }) {
        await tui.type("from the terminal");
        await hubDraft(tui, String(memo.session), "from the terminal");
        if (unavailable === undefined) {
          await webField(web, "from the terminal");
          await webTypes(web, ", the browser");
          await tuiField(tui, "from the terminal, the browser");
        } else {
          // no browser outside the bundle
        }
      },
    },
    {
      name: "a tab switched while its write travels keeps what was typed; the write lands after",
      async run({ stand, clients: { tui }, holds, memo }) {
        const before = tui.app.editorText();
        holds.hold("tui", "workspace_draft_set");
        await tui.type(" and more");
        const first = tui.workbench.active ?? assert.fail("the window shows a session");
        // leaving the tab sends its draft now: held on its way
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        await until(() => holds.waiting("tui", "workspace_draft_set") > 0, "the draft's write held on its way");
        await tui.workbench.activate(first);
        await tuiField(tui, `${before} and more`);
        holds.release("tui", "workspace_draft_set");
        await hubDraft(tui, String(memo.session), `${before} and more`);
        assert.equal(tui.app.editorText(), `${before} and more`, "the hub's answer took nothing back");
      },
    },
    {
      name: "two clients typing at once: the write that reached the hub first wins; the TUI's text is one undo away, told",
      async run({ clients: { tui, web }, holds, memo }) {
        if (unavailable !== undefined) {
          return; // the other client is the browser
        } else {
          const base = tui.app.editorText();
          holds.hold("tui", "workspace_draft_set");
          await tui.type(" + terminal");
          await until(() => holds.waiting("tui", "workspace_draft_set") > 0, "the TUI's write held");
          await webTypes(web, " + browser");
          await hubDraft(tui, String(memo.session), `${base} + browser`);
          holds.release("tui", "workspace_draft_set");
          await tui.told("changed in another window first");
          await tuiField(tui, `${base} + browser`);
          // its own text back by undo, written over the winner's: the browser takes it
          await tui.press("\x1a"); // Ctrl+Z
          await tuiField(tui, `${base} + terminal`);
          await hubDraft(tui, String(memo.session), `${base} + terminal`);
          await webField(web, `${base} + terminal`);
        }
      },
    },
    {
      name: "the browser loses alike: its field takes the winner's text, its own one undo away",
      async run({ clients: { tui, web }, holds, memo }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          const base = tui.app.editorText();
          holds.hold("web", "workspace_draft_set");
          await webTypes(web, " / browser");
          await until(() => holds.waiting("web", "workspace_draft_set") > 0, "the browser's write held");
          await tui.type(" / terminal");
          await hubDraft(tui, String(memo.session), `${base} / terminal`);
          holds.release("web", "workspace_draft_set");
          await webField(web, `${base} / terminal`);
          await web.key("ctrl+z");
          await webField(web, `${base} / browser`);
          await hubDraft(tui, String(memo.session), `${base} / browser`);
          await tuiField(tui, `${base} / browser`);
        }
      },
    },
    {
      name: "the prompt editor has the draft: the other client's field takes no typing; its text comes to both when it closes",
      async run({ clients: { tui, web }, memo }) {
        // an editor that says it reads, then replaces the draft with the line typed in it
        process.env.HARNESS_EDITOR = `sh -c 'echo editing; IFS= read -r line; printf "%s\\n" "$line" > "$0"'`;
        // the keys go to the editor's terminal as a terminal without the kitty protocol sends them
        setKittyProtocolActive(false);
        try {
          await tui.press("\x07"); // Ctrl+G
          await tui.waitForText((text) => text.includes("╭─ message · ") && text.includes("editing"));
          if (unavailable === undefined) {
            await web.waitForText((text) => text.includes("the message is open in the prompt editor"));
            const field = web.page.getByRole("textbox", { name: "Message" });
            assert.equal(await field.isEditable(), false, "the browser's field takes no typing");
          } else {
            // no browser outside the bundle
          }
          await tui.type("from the editor\r");
          await tuiField(tui, "from the editor");
          await hubDraft(tui, String(memo.session), "from the editor");
          if (unavailable === undefined) {
            await webField(web, "from the editor");
            // the field's text and its lock come in one record; the page draws them in its own frames
            await until(() => web.page.getByRole("textbox", { name: "Message" }).isEditable(), "the browser's field open to typing again");
          } else {
            // no browser outside the bundle
          }
        } finally {
          delete process.env.HARNESS_EDITOR;
        }
      },
    },
  ],
});

runScenario(scenario);
