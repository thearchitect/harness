// Images in the TUI by the kitty graphics protocol (the virtual terminal keeps its placements):
// an image the model read is placed where its rows are; scrolled so that its first row is above the
// view while the rest reaches into it, the view's first row places it, cut to the rows in sight; no
// placement is of data the terminal no longer holds, whatever the scrolling did.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { png } from "#testkit/fixtures/png.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

/** A wheel's step over the transcript: up or down. */
const wheel = (up: boolean): string => `\x1b[<${up ? 64 : 65};50;10M`;

export const scenario = defineScenario({
  name: "tui images",
  clients: { tui: { kind: "tui", columns: 100, rows: 30, graphics: "kitty" } },
  steps: [
    {
      name: "an image read is placed; scrolled out through its top, its rows in sight are placed from the view's first row; nothing placed of data gone",
      async run({ stand, clients: { tui } }) {
        // tall: more rows than the view's half
        writeFileSync(join(stand.project, "tall.png"), png(240, 720, 0x80));
        const after = Array.from({ length: 60 }, (_, index) => `after the image, line ${index + 1}`).join("\n\n");
        stand.script([{ toolCalls: [{ name: "read", args: { path: "tall.png" } }] }, { text: after }]);
        await tui.type("look at it");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("after the image, line 60"));
        // the image is sent once it is drawn: up a page at a time until it is in sight
        const id = (): number | undefined => tui.terminal.graphics.commands.find((command) => command.action === "T")?.image;
        const pages: string[] = [];
        for (let page = 0; page < 10 && !tui.images().some((placement) => placement.image === id()); page += 1) {
          const commands = tui.terminal.graphics.commands.length;
          await tui.press("\x1b[5~");
          pages.push(`page ${page}: ${JSON.stringify(tui.terminal.graphics.commands.slice(commands))}`);
        }
        assert.ok(tui.images().some((placement) => placement.image === id()), `the image in sight:\n${tui.text()}\n${JSON.stringify(tui.terminal.graphics.commands)}`);

        // down a wheel's step at a time until its top has left the view while its rows reach into it
        const isCut = (): boolean => tui.images().some((placement) => placement.image === id() && placement.y !== undefined && placement.y > 0);
        let cut = isCut();
        const trace: string[] = [...pages, `in sight: ${JSON.stringify(tui.images())}\n${tui.text()}`];
        for (let step = 0; step < 40 && !cut; step += 1) {
          const commands = tui.terminal.graphics.commands.length;
          await tui.press(wheel(false));
          const text = tui.text().split("\n");
          const placed = tui.images().filter((placement) => placement.image === id());
          const topRows = text.findIndex((line) => line.includes("after the image, line"));
          trace.push(`step ${step}: text from row ${topRows}; placed ${JSON.stringify(placed.map(({ row, rows, y, height }) => ({ row, rows, y, height })))}; commands ${JSON.stringify(tui.terminal.graphics.commands.slice(commands))}`);
          cut = isCut();
          if (!cut && placed.length === 0 && topRows === 0) {
            break; // past it: no step showed it cut
          } else {
            // still the image's whole, or cut
          }
        }
        const placed = tui.images().filter((placement) => placement.image === id());
        assert.ok(cut, `a step showed its lower rows from the view's first row:\n${trace.join("\n")}`);
        assert.deepEqual(
          placed.map((placement) => placement.row),
          [0],
          "placed once, on the transcript's first row",
        );
        // its first row in sight again: the whole image placed where its line is, of the data the terminal holds
        for (let page = 0; page < 3 && !tui.images().some((placement) => placement.image === id() && (placement.y ?? 0) === 0); page += 1) {
          await tui.press("\x1b[5~");
        }
        assert.ok(tui.images().some((placement) => placement.image === id() && (placement.y ?? 0) === 0), `its top in sight again: ${JSON.stringify(tui.images())}`);
        assert.deepEqual(tui.terminal.graphics.refusals, [], "no placement of data gone");
      },
    },
  ],
});

runScenario(scenario);
