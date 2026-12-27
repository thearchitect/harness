// The app's chat field is the TUI's: one table of cases — keys pressed in the field, what it holds
// after them — run in both clients on the same session, with the same result. Words, undo, the
// history on ↑/↓, a large paste kept as a file of the session (its path in the field, the field
// the draft on the hub), a small one as text, completion of commands (Enter sends one) and of
// files (Tab), Esc closing a completion.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { until } from "#testkit/wait.ts";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";

const unavailable = WebDriver.available();

/** A step of a case: text typed, a key by name, a paste, or the message sent. */
type Step = { type: string } | { key: "ctrl+z" | "alt+backspace" | "alt+left" | "alt+right" | "backspace" | "up" | "down" | "enter" | "tab" | "escape" } | { paste: string } | "send";

/**
 * `field`: what the field holds after the steps (a pattern: a kept paste's path in it); `kept`: the
 * text of the file a paste was kept in, the field's last word its path, and the hub's draft the field.
 */
type Case = { name: string; steps: Step[]; field: string | RegExp; input?: string; kept?: string };

const ELEVEN = Array.from({ length: 11 }, (_, index) => `line ${index}`).join("\n");

const CASES: Case[] = [
  { name: "undo: a word a step, a space the next", steps: [{ type: "hello big world" }, { key: "backspace" }, { key: "ctrl+z" }, { key: "ctrl+z" }], field: "hello big" },
  { name: "words: Alt+\u2190 and Alt+Backspace by pi-tui's words", steps: [{ type: "one two.three" }, { key: "alt+left" }, { key: "alt+backspace" }], field: "one twothree" },
  { name: "a large paste is kept as a file of the session: its path in the field, the field the hub's draft", steps: [{ type: "see" }, { paste: ELEVEN }], field: /^see \/\S+\/attachments\/[^/]+\/[0-9a-f]{64}\.txt$/, kept: ELEVEN },
  { name: "a small paste goes in as text", steps: [{ type: "see " }, { paste: "one\ntwo" }], field: "see one\ntwo" },
  { name: "history: \u2191 the last sent, \u2191 the one before, \u2193 back", steps: [{ type: "first" }, "send", { type: "second" }, "send", { key: "up" }, { key: "up" }, { key: "down" }], field: "second" },
  { name: "\u2193 past the newest: the field as it was", steps: [{ type: "third" }, "send", { key: "up" }, { key: "down" }], field: "" },
  { name: "Esc closes the completion, the text stays", steps: [{ type: "/mo" }, { key: "escape" }], field: "/mo", input: "editor" },
  { name: "Tab puts the one file in", steps: [{ type: "see @no" }, { key: "tab" }, { key: "tab" }], field: "see @notes/plan.md " },
  { name: "Enter on a command's name sends it", steps: [{ type: "/mode" }, { key: "enter" }], field: "", input: "picker" },
];

/** What a field holds once it is `expected` (a kept paste's path comes once its file is kept). */
async function fieldIs(read: () => Promise<string> | string, expected: string | RegExp, what: string): Promise<string> {
  if (typeof expected === "string") {
    const text = await read();
    assert.equal(text, expected, what);
    return text;
  } else {
    await until(async () => expected.test(await read()), `${what} matches ${String(expected)}`);
    return await read();
  }
}

/** A kept paste: its file (the field's last word) holds the pasted text. */
function keptAs(field: string, text: string | undefined): void {
  if (text !== undefined) {
    assert.equal(readFileSync(field.split(" ").at(-1) ?? "", "utf8"), text, "the file holds the paste");
  } else {
    // nothing kept
  }
}

/** Waits until the hub keeps `text` as the session's draft (drafts go to the hub a moment after typing). */
async function hubDraft(tui: TuiDriver, sessionId: string, text: string): Promise<void> {
  await until(async () => {
    const { entries } = await tui.client.homeRequest("workspace_get", {});
    return tabsOfEntries(entries).find((tab) => tab.sessionId === sessionId)?.draft?.text === text;
  }, `the hub's draft of ${sessionId} is ${JSON.stringify(text)}`);
}

/** The completion's asks answered, and what they offer drawn: a TUI's frame. */
async function completedTui(tui: TuiDriver): Promise<void> {
  await until(() => tui.workbench.completionsAnswered(), "the completion's answers");
  await tui.settle();
}

/** The completion's asks answered, and what they offer drawn: the page's next two frames. */
async function completedWeb(web: WebDriver): Promise<void> {
  await until(async () => (await web.screen()).completionsAnswered, "the completion's answers");
  await web.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

const TUI_KEYS: Record<string, string> = {
  "ctrl+z": "\x1a",
  "alt+backspace": "\x1b\x7f",
  "alt+left": "\x1b[1;3D",
  "alt+right": "\x1b[1;3C",
  backspace: "\x7f",
  up: "\x1b[A",
  down: "\x1b[B",
  enter: "\r",
  tab: "\t",
  escape: "\x1b",
};

async function inTui(tui: TuiDriver, steps: Step[]): Promise<void> {
  for (const step of steps) {
    if (step === "send") {
      await tui.submit();
    } else if ("type" in step) {
      await tui.type(step.type);
      // a completion it opens comes from the hub
      await completedTui(tui);
    } else if ("paste" in step) {
      await tui.press(`\x1b[200~${step.paste}\x1b[201~`);
    } else {
      await tui.press(TUI_KEYS[step.key] ?? "");
      // completion answers asynchronously (the hub's files)
      await completedTui(tui);
    }
  }
}

async function inWeb(web: WebDriver, steps: Step[]): Promise<void> {
  const field = web.page.getByRole("textbox", { name: "Message" });
  await field.click();
  for (const step of steps) {
    if (step === "send") {
      await web.key("ctrl+enter");
    } else if ("type" in step) {
      await web.keys(step.type);
      await completedWeb(web);
    } else if ("paste" in step) {
      await field.evaluate((node, text) => {
        const data = new DataTransfer();
        data.setData("text/plain", text);
        node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, step.paste);
    } else {
      await web.key(step.key);
      await completedWeb(web);
    }
  }
}

export const scenario = defineScenario({
  name: "chat field",
  stand: { projectFiles: { "notes/plan.md": "the plan\n" } },
  clients: { tui: { kind: "tui", columns: 140, rows: 40 }, web: { kind: "web" } },
  steps: [
    {
      // a session of each client's own: their fields' drafts are the hub's, a shared tab would share them
      name: "a session in each client",
      async run({ stand, clients: { tui, web }, memo }) {
        stand.script(Array.from({ length: 20 }, () => ({ text: "ok" })));
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("ok"));
        // the web takes this one; the TUI goes on in a session of its own
        const first = tui.workbench.activeTab();
        assert.ok(first !== undefined);
        memo.web = first.sessionId;
        await tui.workbench.newTab(first.hub, stand.project);
        await tui.waitForText(() => tui.workbench.activeTab()?.agent !== undefined && tui.workbench.activeTab()?.sessionId !== first.sessionId);
        if (unavailable === undefined) {
          await web.waitForScreen((screen) => screen.tabs.length > 0);
          await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
          await web.waitForText((text) => text.includes("ok"));
        } else {
          // no browser outside the bundle
        }
      },
    },
    ...CASES.map((each) => ({
      name: each.name,
      async run({ clients: { tui, web }, memo }: { clients: { tui: TuiDriver; web: WebDriver }; memo: Record<string, unknown> }) {
        await inTui(tui, each.steps);
        const tuiField = await fieldIs(() => tui.app.editorText(), each.field, "the TUI's field");
        keptAs(tuiField, each.kept);
        if (each.kept !== undefined) {
          await hubDraft(tui, tui.workbench.activeTab()?.sessionId ?? "", tuiField);
        } else {
          // the field says it
        }
        if (each.input !== undefined) {
          await tui.waitForText(() => tui.screen().input === each.input);
        } else {
          // the field's text says it
        }
        await tui.press("\x1b");
        // the field emptied: what is before the cursor and what is after it
        for (let step = 0; tui.app.editorText() !== ""; step += 1) {
          assert.ok(step < 500, "the field never emptied");
          await tui.press("\x7f");
          await tui.press("\x1b[3~");
        }
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await inWeb(web, each.steps);
          const field = web.page.getByRole("textbox", { name: "Message" });
          if (each.input === "picker") {
            await web.waitForScreen((screen) => screen.input === "picker");
          } else {
            const webField = await fieldIs(() => field.inputValue(), each.field, "the web's field");
            keptAs(webField, each.kept);
            if (each.kept !== undefined) {
              await hubDraft(tui, String(memo.web), webField);
            } else {
              // the field says it
            }
          }
          await web.key("escape");
          await web.key("escape");
          await field.fill("");
        }
      },
    })),
  ],
});

runScenario(scenario);
