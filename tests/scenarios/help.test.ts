// The help (Ctrl+H, /help), alike in the TUI and the web app: a list in the editor's place — first
// the keys, the commands and what the session loaded, printed at the transcript's end, then
// harness's documents of the session's hub, each shown there as Markdown. What it shows is the
// window's own: not in the session's file, never the model's. A click on a link to another document
// shows that one too.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

/** The window's items of the active session: the help's tables and documents. */
function shown(tui: TuiDriver): { kind: string; title?: string; path?: string }[] {
  return (tui.screen().agent?.items ?? []).filter((item) => item.kind === "local" || item.kind === "document") as { kind: string; title?: string; path?: string }[];
}

export const scenario = defineScenario({
  name: "help",
  clients: { tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "a session with a message",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "here" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("here"), 30_000);
      },
    },
    {
      name: "TUI: Ctrl+H lists the keys first, then the documents; the first prints the keys, commands and what the session loaded at the end",
      async run({ clients: { tui } }) {
        const before = shown(tui).length;
        await tui.press("\x08"); // Ctrl+H
        await tui.waitForText((text) => text.includes("Keys, commands and what this session loaded") && text.includes("index.md"));
        const picker = tui.workbench.picker;
        assert.equal(picker?.title, "Help");
        assert.ok(picker.items.some((item) => item.description === "operations/keys.md"));
        assert.ok(picker.items.some((item) => item.description === "operations/environment.md"));
        assert.equal(picker.items[1]?.description, "index.md", "the documents' map first among them");
        await tui.press("\r");
        await tui.waitForText(() => shown(tui).length > before);
        const titles = shown(tui)
          .slice(before)
          .map((item) => item.title);
        assert.deepEqual(titles, ["keys: global", "keys: chat", "keys: editing", "keys: lists", "harness commands", "commands", "loaded"]);
        // under the keys, once: Alt works as Ctrl
        const notes = (tui.screen().agent?.items ?? []).flatMap((item) => (item.kind === "local" ? item.footer : []));
        assert.ok(notes.includes("Alt+key works as Ctrl+key everywhere."));
        await tui.waitForText((text) => text.includes("scenario-model.ts"), 30_000);
      },
    },
    {
      name: "TUI: /help, a document shown as Markdown; a click on its link to another document shows that one",
      async run({ clients: { tui } }) {
        await tui.type("/help");
        await tui.submit();
        await tui.waitForText(() => tui.workbench.picker?.title === "Help");
        for (const key of "index.md") {
          await tui.press(key);
        }
        await tui.waitForText((text) => text.includes("→") && text.includes("index.md"));
        await tui.press("\r");
        await tui.waitForText((text) => text.includes("harness docs · index.md"), 30_000);
        assert.equal(shown(tui).at(-1)?.path, "index.md");

        // the link to the architecture, clicked where it shows
        const screen = await tui.waitForText((text) => text.includes("architecture.md"));
        const lines = screen.split("\n");
        const y = lines.findIndex((line) => line.includes("architecture.md") && !line.includes("harness docs"));
        const x = (lines[y] ?? "").indexOf("architecture.md");
        assert.ok(y >= 0 && x >= 0);
        await tui.press(`\x1b[<0;${x + 2};${y + 1}M`);
        await tui.press(`\x1b[<0;${x + 2};${y + 1}m`);
        await tui.waitForText(() => shown(tui).at(-1)?.path === "architecture.md", 30_000);
      },
    },
    {
      name: "what the help showed is the window's: not in the session's file, not in the model's next request",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "again" }]);
        await tui.type("next");
        await tui.submit();
        await tui.waitForText(() => tui.screen().agent?.running === false && JSON.stringify(tui.screen().agent?.items ?? []).includes("again"), 30_000);
        const request = JSON.stringify(stand.requests().at(-1));
        assert.ok(!request.includes("harness docs") && !request.includes("Alt+key works as Ctrl+key"), "not the model's");
        const file = tui.screen().agent?.session?.sessionFile ?? "";
        const stored = readFileSync(file, "utf8");
        assert.ok(!stored.includes("harness docs") && !stored.includes("keys: global"), "not in the session's file");
        assert.ok(shown(tui).some((item) => item.path === "architecture.md"), "still shown in this window");
      },
    },
    {
      name: "web: Ctrl+H, a document drawn as Markdown, a click on its link shows the other",
      async run({ clients: { web } }) {
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await web.key("escape"); // its own new session's folder: the session's tab
        await web.waitForText((text) => text.includes("again"));
        await web.key("alt+h");
        await web.waitForText((text) => text.includes("Keys, commands and what this session loaded"));
        const filter = web.page.getByRole("textbox", { name: "Filter Help" });
        await filter.fill("index.md");
        await filter.press("Enter");
        await web.page.getByLabel("harness docs index.md").waitFor();
        await web.page.getByLabel("harness docs index.md").getByRole("link", { name: "architecture.md" }).first().click();
        await web.page.getByLabel("harness docs architecture.md").waitFor();
      },
    },
    {
      name: "web: display_file's result is the file, drawn as the TUI draws it (Markdown, not the tool's text)",
      async run({ stand, clients: { web } }) {
        writeFileSync(join(stand.project, "shown.md"), "# Shown here\n\n- **bold** item\n");
        stand.script([{ toolCalls: [{ name: "display_file", args: { path: "shown.md" } }] }, { text: "displayed" }]);
        await web.page.getByRole("textbox", { name: "Message" }).fill("show it");
        await web.key("ctrl+enter");
        await web.waitForText((text) => text.includes("displayed"), 30_000);
        await web.page.getByText("Shown here", { exact: true }).waitFor();
        assert.ok(!(await web.text()).includes("**bold**"), "its Markdown drawn");
      },
    },
  ],
});

runScenario(scenario);
