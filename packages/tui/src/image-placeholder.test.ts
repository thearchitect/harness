// The placeholder of an image (image-placeholder.ts) is the plan's reference drawing byte for byte, at
// any size (tests/fixtures/image-placeholder/ made by it: a frame and an icon, a large one, one
// smaller than its icon).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { appPath } from "#protocol/app-root.ts";
import { placeholderPng } from "./image-placeholder.ts";

for (const [width, height] of [
  [480, 270],
  [1600, 900],
  [37, 20],
] as const) {
  test(`${width}×${height}: the reference drawing, byte for byte`, () => {
    const reference = readFileSync(appPath("tests", "fixtures", "image-placeholder", `${width}x${height}.png`));
    assert.ok(placeholderPng(width, height).equals(reference));
  });
}
