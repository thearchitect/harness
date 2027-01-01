// A picture's SVG as PNG through resvg and the manifest's fonts (the development shell's manifest): a
// diagram's, and a terminal's screen in its monospace font.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { prepare, svg } from "#client/diagrams/mermaid.ts";
import { screenSvg, LIGHT_TERMINAL } from "#terminal/svg.ts";
import { Screen } from "#terminal/screen.ts";
import { initRaster, png } from "./raster.ts";

const FLOW = "flowchart TD\n  A[Клиент] -->|ws| B{Hub}\n  B --> C[Agent]";

test("nothing is rasterized before initRaster", () => {
  assert.throws(() => png("<svg xmlns='http://www.w3.org/2000/svg'/>", { scale: 1 }), /initRaster/);
});

test("a PNG of the diagram, scale times its size, on its background or transparent", async () => {
  await Promise.all([prepare(), initRaster()]);
  const drawn = svg(FLOW, "default", { live: false });
  assert.ok(!("failure" in drawn));
  const one = PNG.sync.read(Buffer.from(png(drawn.svg, { scale: 1 })));
  const two = PNG.sync.read(Buffer.from(png(drawn.svg, { scale: 2, background: "white" })));
  assert.ok(one.width > 0 && one.height > 0);
  assert.ok(Math.abs(two.width - 2 * one.width) <= 1, `${two.width} is twice ${one.width}`);
  assert.equal(one.data[3], 0, "transparent without a background");
  assert.deepEqual([...two.data.subarray(0, 4)], [255, 255, 255, 255], "white");
  const darker = PNG.sync.read(Buffer.from(png(drawn.svg, { scale: 1, background: "#13141f" })));
  assert.deepEqual([...darker.data.subarray(0, 4)], [0x13, 0x14, 0x1f, 255]);
});

test("a terminal's screen: its cells in the monospace font, their colours on the terminal's own", async () => {
  await initRaster();
  const screen = new Screen({ cols: 10, rows: 2, scrollback: 0 });
  screen.write("\x1b[1;31mWWWW\x1b[0m\r\n\x1b[44m  \x1b[0m");
  await screen.written();
  const picture = PNG.sync.read(Buffer.from(png(screenSvg(screen.cells(), { colors: LIGHT_TERMINAL }), { scale: 1, fonts: "terminal" })));
  screen.dispose();
  const pixel = (x: number, y: number): number[] => [...picture.data.subarray((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 3)];
  assert.deepEqual(pixel(picture.width - 2, picture.height - 2), [255, 255, 255], "the light terminal's background");
  const red = Array.from({ length: 40 * 18 }, (_, at) => pixel(4 + (at % 40), 4 + Math.floor(at / 40))).filter(([r = 0, g = 0, b = 0]) => r > 150 && g < 100 && b < 100);
  assert.ok(red.length > 20, `the first row's letters drawn in red: ${red.length} pixels`);
  assert.deepEqual(pixel(6, 4 + 17 + 8), [0x24, 0x72, 0xc8], "the second row's blue background");
});
