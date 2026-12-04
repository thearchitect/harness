// An image whose first line scrolled above the view still shows its rows in sight: the view's first
// line gets its placement cut to them (pi-tui's own cut, its registry of placed images).

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { allocateImageId, renderImage, resetCapabilitiesCache, setCapabilities } from "@earendil-works/pi-tui";
import { imageInSight } from "./image-in-sight.ts";

/** A 1×1 PNG: the cells come from the dimensions given. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

after(() => resetCapabilitiesCache());

/** Lines of a transcript: a heading, an image of `rows` rows (its sequence on its first line), a line after. */
function transcript(): { lines: string[]; rows: number } {
  setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const image = renderImage(PNG, { widthPx: 400, heightPx: 400 }, { imageId: allocateImageId(), maxWidthCells: 20 });
  assert.ok(image !== null && image.rows > 4, "a Kitty image of several rows");
  return { lines: ["heading", image.sequence, ...Array.from({ length: image.rows - 1 }, () => ""), "after"], rows: image.rows };
}

test("the image's first line above the view: the view's first line places it, cut to the rows in sight", () => {
  const { lines, rows } = transcript();
  const top = 1 + 3; // three of its rows above the view
  const placed = imageInSight(lines, top, 2);
  assert.ok(placed !== undefined);
  assert.match(placed, /\x1b_G[^;]*\br=2\b/, "two rows in sight");
  assert.match(placed, /\x1b_G[^;]*\by=\d+/, "from its fourth row down");
  assert.equal(imageInSight(lines, 1 + rows - 1, 10)?.match(/\br=(\d+)/)?.[1], "1", "its last row alone");
});

test("no image reaches into the view: nothing placed", () => {
  const { lines, rows } = transcript();
  assert.equal(imageInSight(lines, 1, 5), undefined, "its line in sight: the layout places it");
  assert.equal(imageInSight(lines, 1 + rows, 5), undefined, "wholly above the view");
  assert.equal(imageInSight(["a", "b", "c"], 2, 2), undefined, "no image");
});
