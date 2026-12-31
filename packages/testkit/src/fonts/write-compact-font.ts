// Writes the banner font `compact` (fonts/compact.flf) from its bitmaps (extension/src/banner/compact.ts):
//
//   node packages/testkit/src/fonts/write-compact-font.ts
//
// compact.test.ts fails while the file and the bitmaps differ.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { compactFlf } from "#extension/banner/compact.ts";

export const COMPACT_FONT_FILE = join(import.meta.dirname, "..", "..", "..", "extension", "src", "banner", "fonts", "compact.flf");

if (import.meta.main) {
  writeFileSync(COMPACT_FONT_FILE, compactFlf());
  process.stdout.write(`${COMPACT_FONT_FILE}\n`);
}
