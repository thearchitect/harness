// Images in the TUI by the kitty graphics protocol's Unicode placeholders (the virtual terminal keeps
// the protocol's images and reads the placeholder cells): an image the model read is its rows of
// placeholder cells where its rows are; scrolled so that its first row is above the view, its rows in
// sight are the image's lower rows, from the view's first row, drawn (the terminal holds its data and
// its virtual placement); its data sent once, not at every frame; whatever the scrolling did, no cell
// shows an image the terminal does not hold. A JPEG (a screenshot's format) is transcoded on the
// images' thread once: kept while it is drawn, read from the disk's cache by a window started again.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { readLogs } from "#hub/log-files.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { jpeg } from "#testkit/fixtures/jpeg.ts";
import { png } from "#testkit/fixtures/png.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

/** A wheel's step over the transcript: up or down. */
const wheel = (up: boolean): string => `\x1b[<${up ? 64 : 65};50;10M`;

export const scenario = defineScenario({
  name: "tui images",
  clients: { tui: { kind: "tui", columns: 100, rows: 30, graphics: "kitty" } },
  steps: [
    {
      name: "an image read is its placeholder cells; scrolled out through its top, its lower rows from the view's first row, drawn; its data sent once",
      async run({ stand, clients: { tui } }) {
        // tall: more rows than the view's half
        writeFileSync(join(stand.project, "tall.png"), png(240, 720, 0x80));
        const after = Array.from({ length: 60 }, (_, index) => `after the image, line ${index + 1}`).join("\n\n");
        stand.script([{ toolCalls: [{ name: "read", args: { path: "tall.png" } }] }, { text: after }]);
        await tui.type("look at it");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("after the image, line 60"));

        // up a page at a time until its cells are in sight
        for (let page = 0; page < 10 && tui.placeholders().length === 0; page += 1) {
          await tui.press("\x1b[5~");
        }
        const shown = tui.placeholders();
        assert.equal(shown.length, 1, `the image in sight:\n${tui.text()}`);
        const image = shown[0]?.image ?? 0;
        assert.ok(shown[0]?.drawn, "the terminal holds its data and its virtual placement");
        assert.deepEqual(tui.images(), [], "no placement of pi-tui's: the cells show it");
        const sent = (): number => tui.terminal.graphics.commands.filter((command) => command.image === image && command.action === "t").length;
        assert.equal(sent(), 1);

        // down a wheel's step at a time until its top has left the view while its rows reach into it
        const cut = (): boolean => tui.placeholders().some((region) => region.image === image && region.row === 0 && region.imageRow > 0);
        const trace: string[] = [];
        for (let step = 0; step < 60 && !cut(); step += 1) {
          await tui.press(wheel(false));
          trace.push(`step ${step}: ${JSON.stringify(tui.placeholders())}`);
        }
        assert.ok(cut(), `a step showed its lower rows from the view's first row:\n${trace.join("\n")}`);
        const region = tui.placeholders().find((candidate) => candidate.image === image);
        assert.ok(region?.drawn, "drawn: its data and placement held");

        // back up to its whole: the same data, not sent again
        for (let page = 0; page < 3 && !tui.placeholders().some((candidate) => candidate.image === image && candidate.imageRow === 0); page += 1) {
          await tui.press("\x1b[5~");
        }
        assert.ok(tui.placeholders().some((candidate) => candidate.image === image && candidate.imageRow === 0 && candidate.drawn), `its top in sight again: ${JSON.stringify(tui.placeholders())}`);
        assert.equal(sent(), 1, "sent once: the terminal keeps it");
        assert.deepEqual(tui.terminal.graphics.refusals, [], "nothing refused");
      },
    },
    {
      name: "a Mermaid block is an image: its placeholder cells, drawn, its code not shown",
      async run({ stand, clients: { tui } }) {
        const before = new Set(tui.placeholders().map((region) => region.image));
        stand.script([{ text: ["```mermaid", "flowchart LR", "  A[Client] --> B[Hub]", "```", "", "the diagram ends here"].join("\n") }]);
        await tui.type("draw the flow");
        await tui.submit();
        const diagram = (): boolean => tui.placeholders().some((region) => !before.has(region.image));
        await tui.waitForText((screen) => screen.includes("the diagram ends here") && diagram());
        const region = tui.placeholders().find((candidate) => !before.has(candidate.image));
        assert.ok(region?.drawn, `the terminal holds its data and its placement: ${JSON.stringify(tui.placeholders())}`);
        assert.ok(!tui.text().includes("A[Client] --> B[Hub]"), "its code not shown");
        assert.deepEqual(tui.terminal.graphics.refusals, [], "nothing refused");
      },
    },
    {
      name: "a JPEG read is transcoded on the images' thread once, not again while it is drawn, and read from the disk's cache by a window started again",
      async run({ stand, clients: { tui } }) {
        const ready = async (window: TuiDriver): Promise<{ key: string; from: string }[]> => {
          await window.settle(); // the window waits on its images' answers
          await window.flushLog();
          return readLogs(stand.layout.log)
            .filter((record) => record.event === "client_image_ready")
            .map((record) => ({ key: String(record.key), from: String(record.from) }));
        };
        const before = new Set(tui.placeholders().map((region) => region.image));
        writeFileSync(join(stand.project, "shot.jpg"), jpeg(300, 200, 0x60, { seed: 3 }));
        stand.script([{ toolCalls: [{ name: "read", args: { path: "shot.jpg" } }] }, { text: "the screenshot is read" }]);
        await tui.type("look at the screenshot");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("the screenshot is read"));
        const first = await ready(tui);
        assert.deepEqual(
          first.map((record) => record.from),
          ["transcoded"],
          `transcoded once: ${JSON.stringify(first)}`,
        );
        const shown = tui.placeholders().find((region) => !before.has(region.image));
        assert.ok(shown?.drawn, `its PNG's cells in sight, the terminal holds it: ${JSON.stringify(tui.placeholders())}`);

        // scrolled away and back: drawn again from what the window keeps, nothing asked
        for (const key of ["\x1b[5~", "\x1b[5~", "\x1b[6~", "\x1b[6~", "\x1b[6~"]) {
          await tui.press(key);
        }
        assert.deepEqual(await ready(tui), first, "not transcoded again");

        // a window started again on this machine: the same image read from the disk's cache
        const again = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui-again", capabilities: ["component-bridge"] }), {
          cwd: stand.project,
          columns: 100,
          rows: 30,
          graphics: "kitty",
          home: tui.home,
        });
        try {
          await again.waitForText((screen) => screen.includes("the screenshot is read"));
          const all = await ready(again);
          assert.deepEqual(
            all.map((record) => record.from),
            ["transcoded", "cache"],
            `from the cache: ${JSON.stringify(all)}`,
          );
          assert.deepEqual(again.terminal.graphics.refusals, [], "nothing refused");
        } finally {
          again.stop();
        }
      },
    },
  ],
});

runScenario(scenario);
