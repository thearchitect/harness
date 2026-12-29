// A session's journal as the model reads it in a list: an entry in one line or a few (an answer's
// text, then each of its calls), each `{ n, at, kind, text }` — `n` the journal's entry number, the
// one transcript_get takes. What only keeps the session's state (modes, finishes, the system prompt,
// lanes, inventories) is `other`; the rest is what was said and done.

import { ENTRY, sentFrom } from "#protocol/entry-types.ts";
import { ENTRY_TYPES } from "#protocol/documents/entries.ts";
import type { JournalLine } from "#protocol/hub.ts";

export const ROW_KINDS = ["user", "assistant", "call", "result", "bash", "task", "event", "custom", "other"] as const;
export type RowKind = (typeof ROW_KINDS)[number];

export type TranscriptRow = { n: number; at: string; kind: RowKind; text: string };

/** At most this many characters of a row's text. */
export const ROW_TEXT_MAX = 200;

/** The kinds a list holds when it names none: everything but the session's bookkeeping. */
export const DEFAULT_KINDS: readonly RowKind[] = ROW_KINDS.filter((kind) => kind !== "other");

type Block = { type?: unknown; text?: unknown; name?: unknown; arguments?: unknown; data?: unknown; mimeType?: unknown };
type RawMessage = { role?: unknown; content?: unknown; toolName?: unknown; isError?: unknown; command?: unknown; exitCode?: unknown; customType?: unknown; details?: unknown; summary?: unknown };
type RawEntry = { type?: unknown; timestamp?: unknown; message?: RawMessage; customType?: unknown; content?: unknown; details?: unknown; data?: unknown; name?: unknown; summary?: unknown; provider?: unknown; modelId?: unknown };

/** The entries of harness that tell what was done: a task's record, an event. */
const TOLD = new Set<string>([ENTRY_TYPES.task.type, ENTRY_TYPES.event.type]);

/** harness's own entries and messages that only keep the session's state. */
const BOOKKEEPING = new Set<string>([...Object.values(ENTRY_TYPES).map((entry) => entry.type), ENTRY.modeSelector, "harness-event"]);

/** A text in one line, cut at ROW_TEXT_MAX. */
export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > ROW_TEXT_MAX ? `${line.slice(0, ROW_TEXT_MAX - 1)}…` : line;
}

/** A text's first line that is not empty. */
function firstLine(text: string): string {
  return oneLine(text.split("\n").find((line) => line.trim() !== "") ?? "");
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  } else if (Array.isArray(content)) {
    return (content as Block[])
      .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : block.type === "image" ? `[image ${String(block.mimeType ?? "")}]` : ""))
      .filter((text) => text !== "")
      .join("\n");
  } else {
    return "";
  }
}

/** An entry's rows: none for a line that is no entry. */
export function entryRows(line: JournalLine): TranscriptRow[] {
  let entry: RawEntry;
  try {
    entry = JSON.parse(line.line) as RawEntry;
  } catch {
    return []; // malformed: no entry, as pi skips it
  }
  const at = typeof entry.timestamp === "string" ? entry.timestamp : "";
  const row = (kind: RowKind, text: string): TranscriptRow => ({ n: line.n, at, kind, text });
  switch (entry.type) {
    case "message":
      return messageRows(entry.message ?? {}, row);
    case "custom_message": {
      const type = String(entry.customType ?? "");
      const from = sentFrom({ role: "custom", customType: entry.customType, details: entry.details });
      if (from !== undefined) {
        return [row("user", `from ${from.name}: ${firstLine(textOf(entry.content))}`)];
      } else if (BOOKKEEPING.has(type)) {
        return [row("other", `${type}: ${firstLine(textOf(entry.content))}`)];
      } else {
        return [row("custom", `${type}: ${firstLine(textOf(entry.content))}`)];
      }
    }
    case "custom": {
      const type = String(entry.customType ?? "");
      if (type === ENTRY_TYPES.task.type) {
        const task = (entry.data as { task?: { id?: unknown; name?: unknown; title?: unknown; state?: unknown } } | undefined)?.task;
        return [row("task", oneLine(`${String(task?.id ?? "?")} ${task?.name !== undefined ? String(task.name) : String(task?.title ?? "")}: ${String(task?.state ?? "?")}`))];
      } else if (type === ENTRY_TYPES.event.type) {
        const event = entry.data as { id?: unknown; text?: unknown } | undefined;
        return [row("event", `${String(event?.id ?? "?")} ${firstLine(String(event?.text ?? ""))}`)];
      } else if (BOOKKEEPING.has(type) && !TOLD.has(type)) {
        return [row("other", type)];
      } else {
        return [row("custom", type)];
      }
    }
    case "session_info":
      return [row("other", oneLine(`session name: ${String(entry.name ?? "")}`))];
    case "model_change":
      return [row("other", oneLine(`model: ${String(entry.provider ?? "")}/${String(entry.modelId ?? "")}`))];
    case "compaction":
    case "branch_summary":
      return [row("other", `${String(entry.type)}: ${firstLine(String(entry.summary ?? ""))}`)];
    default:
      return [row("other", String(entry.type ?? "?"))];
  }
}

function messageRows(message: RawMessage, row: (kind: RowKind, text: string) => TranscriptRow): TranscriptRow[] {
  switch (message.role) {
    case "user":
      return [row("user", firstLine(textOf(message.content)))];
    case "assistant": {
      const blocks = Array.isArray(message.content) ? (message.content as Block[]) : [];
      const text = firstLine(textOf(blocks.filter((block) => block.type === "text")));
      const calls = blocks.filter((block) => block.type === "toolCall").map((block) => row("call", oneLine(`${String(block.name ?? "?")} ${JSON.stringify(block.arguments ?? {})}`)));
      return [...(text !== "" || calls.length === 0 ? [row("assistant", text)] : []), ...calls];
    }
    case "toolResult": {
      const text = textOf(message.content);
      const bytes = Buffer.byteLength(text);
      return [row("result", oneLine(`${String(message.toolName ?? "?")}${message.isError === true ? " (error)" : ""}: ${firstLine(text)} · ${bytes} bytes`))];
    }
    case "bashExecution":
      return [row("bash", oneLine(`$ ${String(message.command ?? "")} → exit ${String(message.exitCode ?? "?")}`))];
    case "custom": {
      const from = sentFrom(message);
      return [from !== undefined ? row("user", `from ${from.name}: ${firstLine(textOf(message.content))}`) : row("custom", `${String(message.customType ?? "")}: ${firstLine(textOf(message.content))}`)];
    }
    default:
      return [row("other", String(message.role ?? "?"))];
  }
}

/** One entry whole, as the model reads it: its images' bytes left out, their type and size said. */
export function entryWhole(line: JournalLine): Record<string, unknown> {
  let entry: unknown;
  try {
    entry = JSON.parse(line.line) as unknown;
  } catch {
    return { n: line.n, line: line.line };
  }
  const withoutImages = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(withoutImages);
    } else if (typeof value === "object" && value !== null) {
      const object = value as Record<string, unknown>;
      if (object.type === "image" && typeof object.data === "string") {
        return `[image ${String(object.mimeType ?? "")}, ${Math.floor((object.data.length * 3) / 4)} bytes]`;
      } else {
        return Object.fromEntries(Object.entries(object).map(([key, inner]) => [key, withoutImages(inner)]));
      }
    } else {
      return value;
    }
  };
  return { n: line.n, entry: withoutImages(entry) };
}
