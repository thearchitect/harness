// A diagram's SVG as PNG through resvg and the manifest's fonts (the development shell's manifest).

import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { prepare, svg } from "#client/diagrams/mermaid.ts";
import { initRaster, png } from "./diagram-raster.ts";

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
