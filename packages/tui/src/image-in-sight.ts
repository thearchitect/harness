// An image placed above the view whose rows reach into it. A Kitty image is placed by its first
// line and drawn downward: when that line scrolls out of sight the terminal gets no placement, and
// the image's rows in sight stay empty. pi-tui's layout places the cut image on the view's first row
// only for a scroll view that spans the screen; the transcript starts after the strip, so it does
// that itself.

import { croppedImageLine, tallestImageRows } from "./pi-internals.ts";

export type ImageCut = (line: string, hidden: number, visible: number) => string | undefined;

/**
 * The view's first line with the placement of the image that reaches into it from above, cut to the
 * rows in sight; undefined when none does. `top`: the view's first line in `lines`, `height` its rows.
 */
export function imageInSight(lines: readonly string[], top: number, height: number, cut: ImageCut = croppedImageLine, tallest: number = tallestImageRows()): string | undefined {
  for (let line = top - 1; line >= Math.max(0, top - tallest); line -= 1) {
    const cropped = cut(lines[line] ?? "", top - line, height);
    if (cropped !== undefined) {
      return cropped;
    } else {
      // no image placed on this line, or one that ends above the view
    }
  }
  return undefined;
}
