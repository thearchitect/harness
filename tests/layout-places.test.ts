// The places of other scripts' letters the TUI guesses by are xkeyboard-config's, as its generator
// writes them (packages/testkit/src/docs/write-layout-places.ts): regenerate it when this fails.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LAYOUT_PLACES_FILE, layoutPlacesSource, layoutSources } from "#testkit/docs/write-layout-places.ts";

test("the letters' places are the generator's", () => {
  const { symbols, keysymdef } = layoutSources();
  assert.equal(readFileSync(LAYOUT_PLACES_FILE, "utf8"), layoutPlacesSource(symbols, keysymdef), "node packages/testkit/src/docs/write-layout-places.ts");
});
