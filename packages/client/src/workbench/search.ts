// Searching a session: where a search starts. One rule for every client; what a query matches in an
// item is model/item-text.ts's, its matches on the branch the transcript's source's
// (transcript-source.ts search: the store's search and the lanes').

import type { Matches } from "../model/agent-model.ts";

/**
 * The match a search starts on: the nearest at or above where the view was (the place on the branch
 * of its top item; undefined: the end it followed); when all are below it, the nearest below.
 */
export function startingMatch(matches: Matches, origin: number | undefined): number {
  if (matches.keys.length === 0) {
    return -1;
  } else {
    const limit = origin ?? Number.POSITIVE_INFINITY;
    let best = 0;
    for (let index = matches.keys.length - 1; index >= 0; index -= 1) {
      if ((matches.positions.get(matches.keys[index] ?? "") ?? 0) <= limit) {
        best = index;
        break;
      } else {
        // below the view
      }
    }
    return best;
  }
}
