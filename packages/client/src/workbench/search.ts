// Searching a session: where a query's matches are shown. One rule for every client; what a query
// matches in an item is model/item-text.ts's.
//
//   - A tool's result is drawn with its call: its matches are shown on the block of the message
//     that made the call (the item's display key).

import type { TranscriptItem } from "../model/agent-model.ts";
import { itemText, occurrences, type Matcher } from "../model/item-text.ts";

/** The item whose block shows an item: a tool's result is shown with the message that called it. */
export function displayKeys(items: readonly TranscriptItem[]): Map<string, string> {
  const callers = new Map<string, string>();
  const shown = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "message" && item.message.role === "assistant" && Array.isArray(item.message.content)) {
      for (const block of item.message.content as { type?: string; id?: string }[]) {
        if (block.type === "toolCall" && block.id !== undefined) {
          callers.set(block.id, item.key);
        } else {
          // text and thinking
        }
      }
      shown.set(item.key, item.key);
    } else if (item.kind === "message" && item.message.role === "toolResult") {
      shown.set(item.key, callers.get(String(item.message.toolCallId)) ?? item.key);
    } else {
      shown.set(item.key, item.key);
    }
  }
  return shown;
}

/** A query's matches in a session: the blocks that show them (oldest first) and how many occurrences each has. */
export type Matches = { keys: string[]; counts: Map<string, number> };

export function findMatches(items: readonly TranscriptItem[], matcher: Matcher): Matches {
  const shown = displayKeys(items);
  const counts = new Map<string, number>();
  const keys: string[] = [];
  if (matcher.query !== "") {
    for (const item of items) {
      const found = occurrences(itemText(item), matcher).length;
      if (found > 0) {
        const key = shown.get(item.key) ?? item.key;
        if (!counts.has(key)) {
          keys.push(key);
        } else {
          // the block has matches from another of its items (its call and the result)
        }
        counts.set(key, (counts.get(key) ?? 0) + found);
      } else {
        // no match here
      }
    }
  } else {
    // an empty query matches nothing
  }
  return { keys, counts };
}

/**
 * The match a search starts on: the nearest at or above where the view was (its top item, or the
 * end it followed); when all are below it, the nearest below.
 */
export function startingMatch(items: readonly TranscriptItem[], keys: readonly string[], origin: string | undefined): number {
  if (keys.length === 0) {
    return -1;
  } else {
    const order = new Map(items.map((item, index) => [item.key, index]));
    const limit = origin !== undefined ? (order.get(origin) ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
    let best = 0;
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      if ((order.get(keys[index] ?? "") ?? 0) <= limit) {
        best = index;
        break;
      } else {
        // below the view
      }
    }
    return best;
  }
}
