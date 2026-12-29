// What a query matches in a session's item: one rule for every client, and for the client's store,
// which keeps each entry's searchable text (store/ingest.ts).
//
//   - A query of small letters matches regardless of case; one with a capital matches it exactly.
//   - An item is searched by the values it holds, not their JSON: the text of messages and
//     thinking, a call's name and every string among its arguments (a script with its quotes and
//     line breaks reads as written), a tool's output, an extension's data. Images and `details`
//     are not text to search.

import type { TranscriptItem } from "./agent-model.ts";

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
