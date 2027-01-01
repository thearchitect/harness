// The session's search, the same in the TUI and the web: a dialog in the editor's place (Ctrl/Alt+F),
// every key searching again by the values of the session — a tool's output collapsed included; the
// current match's block opens and its line comes to the middle; lines with the query on the theme's
// violet, the query itself in accent; ↑ older, ↓ newer; Esc goes back where the view was, Enter
// stays and keeps the block open.

import assert from "node:assert/strict";
import { getTheme } from "#tui/pi-internals.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { watched } from "#testkit/watchdog.ts";

const unavailable = WebDriver.available();

/** A command printing 40 lines, the 20th with the needle: collapsed, its output hides it. */
const needleAt = (tag: string): string => `seq 1 40 | sed 's/^20$/needle ${tag}/'`;

/** A theme color's hex, as the virtual terminal reports a cell's truecolor. */
function hexOf(sequence: string): string | undefined {
  const match = /\[(?:38|48);2;(\d+);(\d+);(\d+)m/.exec(sequence);
  return match !== null ? `#${[match[1], match[2], match[3]].map((part) => Number(part).toString(16).padStart(2, "0")).join("")}` : undefined;
}

export const scenario = defineScenario({
  name: "search",
  clients: { tui: { kind: "tui", columns: 120, rows: 30 }, web: { kind: "web" } },
  steps: [
    {
      name: "a session with the needle in three outputs, collapsed, and much between",
      async run({ stand, clients: { tui } }) {
        stand.script([
          // a turn with text alone ends the run: the text goes with the next call
          { toolCalls: [{ name: "bash", args: { command: needleAt("one"), timeout_seconds: 600 } }] },
          { text: Array.from({ length: 30 }, (_, index) => `filler line ${index}`).join("\n\n"), toolCalls: [{ name: "bash", args: { command: needleAt("two"), timeout_seconds: 600 } }] },
          { text: "between the second and the third", toolCalls: [{ name: "bash", args: { command: needleAt("three"), timeout_seconds: 600 } }] },
          { text: "the last answer" },
        ]);
        await tui.type("make a long session");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("the last answer"));
      },
    },
    {
      name: "the TUI: the search in the editor's place finds the newest match, opens its block, centers its line, marks it violet",
      async run({ clients: { tui } }) {
        await tui.act("transcript.search");
        assert.equal(tui.screen().zones.editor.kind, "search");
        await tui.type("needle");
        const screen = tui.screen();
        assert.equal(screen.zones.editor.kind === "search" ? screen.zones.editor.search.position : -1, 3);
        assert.equal(screen.zones.editor.kind === "search" ? screen.zones.editor.search.total : -1, 3);
        const lines = (await tui.waitForText((text) => text.includes("needle three") && text.includes("3 of 3"))).split("\n");
        const at = lines.findIndex((line) => line.includes("needle three"));
        const border = lines.findIndex((line) => line.includes("search") && line.includes("3 of 3"));
        // the transcript's area is above the frame: the line in its middle (±1)
        assert.ok(Math.abs(at - Math.floor((border - 1) / 2)) <= 2, `the match's line in the middle: line ${at} of ${border}\n${lines.join("\n")}`);

        // the query in accent, its line on customMessageBg; the current block's bar
        const theme = getTheme();
        const row = tui.terminal.cells()[at] ?? [];
        const text = row.map((cell) => cell.chars || " ").join("");
        const start = text.indexOf("needle");
        const accent = hexOf(theme.getFgAnsi("accent"));
        const violet = hexOf(theme.getBgAnsi("customMessageBg"));
        assert.ok(row[start]?.bg !== undefined && row[start]?.bold === true, "the query marked");
        assert.equal(row[start]?.bg, accent ?? row[start]?.bg);
        assert.equal(row[start + 8]?.bg, violet ?? row[start + 8]?.bg, "its line on the violet background");
        assert.ok(lines.some((line) => line.includes("\u258c")), "the current block's bar");

        // a smaller window: the match in the middle of it too
        tui.terminal.resizeTo(80, 24);
        await tui.settle();
        const small = (await tui.waitForText((text) => text.includes("3 of 3"))).split("\n");
        const smallAt = small.findIndex((line) => line.includes("needle three"));
        const smallBorder = small.findIndex((line) => line.includes("search") && line.includes("3 of 3"));
        assert.ok(Math.abs(smallAt - Math.floor((smallBorder - 1) / 2)) <= 2, `the match's line in the middle of the smaller window: line ${smallAt} of ${smallBorder}\n${small.join("\n")}`);
        tui.terminal.resizeTo(120, 30);
        await tui.settle();
      },
    },
    {
      name: "the TUI: ↑ goes to the older match (its block opens, the newer closes), ↓ back; Esc returns to the end",
      async run({ clients: { tui } }) {
        await tui.press("\x1b[A");
        await tui.waitForText((text) => text.includes("needle two") && text.includes("2 of 3"));
        assert.ok(!tui.text().includes("needle three"), "the newer block closed again");
        await tui.press("\x1b[A");
        await tui.press("\x1b[A");
        await tui.waitForText((text) => text.includes("wrapped") && text.includes("3 of 3"));
        await tui.press("\x1b");
        await tui.waitForText((text) => text.includes("the last answer") && !text.includes("3 of 3"));
        assert.equal(tui.screen().search, undefined);
        assert.equal(tui.screen().zones.editor.kind, "editor");
      },
    },
    {
      name: "the TUI: Enter stays at the match, its block kept open",
      async run({ clients: { tui } }) {
        await tui.act("transcript.search");
        // the last query is in the field
        await tui.waitForText((text) => text.includes("3 of 3"));
        await tui.press("\x1b[A");
        await tui.waitForText((text) => text.includes("needle two"));
        const key = tui.screen().search?.current ?? "";
        await tui.press("\r");
        await tui.waitForText((text) => text.includes("needle two") && !text.includes("of 3"));
        assert.deepEqual(tui.screen().view?.open, [key]);
        assert.equal(tui.screen().zones.editor.kind, "editor");
      },
    },
    {
      name: "the web: the same dialog, marks drawn by the browser, the bar, ↑ and Esc",
      async run({ clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await web.waitForScreen((screen) => screen.tabs.length > 0);
          if ((await web.screen()).editor !== "editor") {
            await web.page.keyboard.press("Escape");
          } else {
            // on the session
          }
          await web.waitForText((text) => text.includes("the last answer"));
          await web.key("alt+f");
          await web.waitForScreen((screen) => screen.editor === "search");
          await web.page.getByRole("textbox", { name: "Search the session" }).fill("needle");
          await web.waitForText((text) => text.includes("3 of 3") && text.includes("needle three"));
          // the marks are drawn on the frame after the rows: waited for, not read at once
          await watched(
            web.page.waitForFunction(() => {
              const highlights = (globalThis as unknown as { CSS: { highlights: Map<string, { size: number }> } }).CSS.highlights;
              return (highlights.get("harness-search-hit")?.size ?? 0) > 0 && (highlights.get("harness-search-line")?.size ?? 0) > 0;
            }),
            "the search's marks drawn",
          );
          await web.page.getByRole("textbox", { name: "Search the session" }).press("ArrowUp");
          await web.waitForText((text) => text.includes("2 of 3") && text.includes("needle two"));
          await web.page.getByRole("textbox", { name: "Search the session" }).press("Escape");
          await web.waitForScreen((screen) => screen.editor === "editor");
        }
      },
    },
  ],
});

runScenario(scenario);
