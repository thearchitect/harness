// On iOS and Android the search's marks come with the native builds: the transcript there shows the
// current match's bar and opens its block; the page's highlights are the web's (search-marks.web.ts).

import type { SearchView } from "#client/workbench/workbench.ts";

export function paintSearch(_root: unknown, _search: SearchView | undefined, _colors: { line: string; hit: string }): void {
  // no page to mark
}

/** The row's own top in the middle: nothing finer here. */
export function matchOffset(_root: unknown, _key: string, _search: SearchView): number | undefined {
  return 0;
}
