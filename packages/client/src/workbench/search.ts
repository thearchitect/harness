// Searching a session: what a query matches and where it is shown. One rule for every client.
//
//   - A query of small letters matches regardless of case; one with a capital matches it exactly.
//   - An item is searched by the values it holds, not their JSON: the text of messages and
//     thinking, a call's name and every string among its arguments (a script with its quotes and
//     line breaks reads as written), a tool's output, an extension's data. Images and `details`
//     are not text to search.
//   - A tool's result is drawn with its call: its matches are shown on the block of the message
//     that made the call (the item's display key).

import type { TranscriptItem } from "../model/agent-model.ts";

/** The search's rule for a query: smart case. */
export type Matcher = { query: string; caseSensitive: boolean };

export function matcherOf(query: string): Matcher {
  return { query, caseSensitive: query !== query.toLowerCase() };
}

/** Where `matcher` occurs in `text`: each occurrence's start and end (UTF-16 indexes). */
export function occurrences(text: string, matcher: Matcher): { start: number; end: number }[] {
  if (matcher.query === "") {
    return [];
  } else {
    const haystack = matcher.caseSensitive ? text : text.toLowerCase();
    const needle = matcher.caseSensitive ? matcher.query : matcher.query.toLowerCase();
    const found: { start: number; end: number }[] = [];
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
      found.push({ start: at, end: at + needle.length });
    }
    return found;
  }
}

/** Every string among a value's values, depth first (a call's arguments, an extension's data). */
function strings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
  } else if (typeof value === "number" || typeof value === "boolean") {
    out.push(String(value));
  } else if (Array.isArray(value)) {
    for (const element of value) {
      strings(element, out);
    }
  } else if (value !== null && typeof value === "object") {
    for (const element of Object.values(value)) {
      strings(element, out);
    }
  } else {
    // nothing to read
  }
}

/** The searchable text of an item: its values, one per line. */
export function itemText(item: TranscriptItem): string {
  const out: string[] = [];
  switch (item.kind) {
    case "message": {
      const content = item.message.content;
      if (typeof content === "string") {
        out.push(content);
      } else if (Array.isArray(content)) {
        for (const block of content as { type?: string; text?: string; thinking?: string; name?: string; arguments?: unknown }[]) {
          if (block.type === "text" && block.text !== undefined) {
            out.push(block.text);
          } else if (block.type === "thinking" && block.thinking !== undefined) {
            out.push(block.thinking);
          } else if (block.type === "toolCall") {
            out.push(block.name ?? "");
            strings(block.arguments, out);
          } else {
            // an image: nothing to read
          }
        }
      } else {
        // no content
      }
      const message = item.message as { role?: string; command?: unknown; output?: unknown };
      if (message.role === "bashExecution") {
        strings([message.command, message.output], out);
      } else {
        // its content is all of it
      }
      break;
    }
    case "custom":
      strings(item.data, out);
      break;
    case "compaction":
    case "branch":
      out.push(item.summary);
      break;
    case "local":
    case "document":
      break; // this window's own and the session's tables of names: the help, a document, what the session loaded
    case "gap":
      break; // not loaded yet: searched when it is
    case "notice":
      out.push(item.text);
      break;
    default:
      throw new Error(`unknown transcript item: ${JSON.stringify(item satisfies never)}`);
  }
  return out.join("\n");
}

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
