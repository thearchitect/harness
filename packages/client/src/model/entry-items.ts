// A journal's entry as a transcript draws it, the same for the agent model and the client's store
// (store/ingest.ts): its items, and the notices the items bring after them — measured against what
// came before them on the branch (notices.ts), the scan moving on with each item.

import type { Inventory } from "#protocol/hap.ts";
import type { InventoryEntryData } from "#protocol/inventory.ts";
import { LANE_ENTRY } from "#protocol/lanes.ts";
import { STATUS_ENTRY } from "#protocol/tasks.ts";
import type { Lane } from "#protocol/state.ts";
import { customData, ENTRY_TYPES, isCustom, readEntry } from "#protocol/documents/entries.ts";
import type { Message, TranscriptItem } from "./agent-model.ts";
import { afterWarming, assistantNotices, summaryNotice, warmingNotice, withPrefixChange, type NoticeScan } from "./notices.ts";
import { inventoryItems } from "./tables.ts";

/** An entry of a journal (pi's SessionEntry): its fields read by name. */
export type Entry = { type: string; id: string; [key: string]: unknown };

/** The set of the last `harness-inventory` entry among these. */
export function lastInventory(entries: readonly Entry[]): Inventory | undefined {
  return customData<InventoryEntryData>(ENTRY_TYPES.inventory, entries.findLast((candidate) => isCustom(ENTRY_TYPES.inventory, candidate)))?.inventory;
}

/** An entry's items: what the session loaded draws as tables (tables.ts), any other entry as one item or none. */
export function itemsOfEntry(entry: Entry): TranscriptItem[] {
  const inventory = customData<InventoryEntryData>(ENTRY_TYPES.inventory, entry);
  if (inventory !== undefined) {
    return inventoryItems(entry.id, inventory);
  } else if (isCustom(ENTRY_TYPES.inventory, entry)) {
    return []; // a format this client does not read
  } else {
    const item = itemOfEntry(entry);
    return item !== undefined ? [item] : [];
  }
}

function itemOfEntry(entry: Entry): TranscriptItem | undefined {
  const lane: { lane?: Lane } = entry.lane !== undefined ? { lane: entry.lane as Lane } : {};
  switch (entry.type) {
    case "message":
      return { kind: "message", key: entry.id, message: entry.message as Message, ...lane };
    case "custom":
      if (entry.customType === LANE_ENTRY) {
        return undefined; // a lane's anchor says where the lane's messages go (protocol/lanes.ts): it is not drawn
      } else if (isCustom(ENTRY_TYPES.refused, entry)) {
        // a run that did not start: red, as the session's problems are
        const data = customData<{ reason: string }>(ENTRY_TYPES.refused, entry);
        return data !== undefined ? { kind: "notice", key: entry.id, level: "error", text: `Run refused: ${data.reason}`, ...lane } : undefined;
      } else if (entry.customType === STATUS_ENTRY) {
        // the operator's /task-list or /event-list: grey, whole, never the model's
        const data = customData<{ command: string; text: string }>(ENTRY_TYPES.status, entry);
        return data !== undefined ? { kind: "notice", key: entry.id, level: "dim", text: `${data.command}\n${data.text}`, ...lane } : undefined;
      } else {
        return { kind: "custom", key: entry.id, customType: String(entry.customType), data: entry.data, ...lane };
      }
    case "custom_message":
      return entry.display === false
        ? undefined
        : { kind: "message", key: entry.id, message: { role: "custom", customType: entry.customType, content: entry.content, display: true, details: entry.details }, ...lane };
    case "compaction":
      return { kind: "compaction", key: entry.id, summary: String(entry.summary ?? ""), tokensBefore: entry.tokensBefore as number | undefined, usage: entry.usage };
    case "branch_summary":
      return { kind: "branch", key: entry.id, summary: String(entry.summary ?? ""), usage: entry.usage };
    case "usage": {
      // a request that kept the prompt's cache warm: what it cost
      if (entry.kind === "cache_warm") {
        const cost = (entry.usage as { cost?: { total?: number } } | undefined)?.cost?.total ?? 0;
        const note = typeof entry.note === "string" ? entry.note : undefined;
        const notice = warmingNotice(cost, note);
        return { kind: "notice", key: entry.id, ...notice, warm: { cost, ...(note !== undefined ? { note } : {}), entry: { provider: entry.provider as string | undefined, model: entry.model as string | undefined, timestamp: entry.timestamp as string | undefined, usage: entry.usage } } };
      } else {
        return undefined; // other usage: not drawn
      }
    }
    default:
      return undefined; // model and thinking changes, labels, session info: not drawn
  }
}

/**
 * Whether an item is an attempt pi retried that wrote nothing: an answer that ended in an error with
 * no thinking, text or call, which a null context edit of pi's left out of the model's context
 * (`omitted`: the ids of such entries). Shown to nobody, the operator neither (core/session-projection.ts
 * is the model's side); an empty error the run ended on is no retried attempt, and stays.
 */
export function emptyRetried(item: TranscriptItem, omitted: ReadonlySet<string>): boolean {
  if (item.kind !== "message" || item.message.role !== "assistant" || item.message.stopReason !== "error" || item.lane !== undefined) {
    return false;
  } else if (!omitted.has(item.key)) {
    return false;
  } else {
    const blocks = Array.isArray(item.message.content) ? (item.message.content as { type?: unknown; text?: unknown; thinking?: unknown }[]) : [];
    return !blocks.some((block) => block.type === "toolCall" || (block.type === "text" && block.text !== "") || (block.type === "thinking" && block.thinking !== ""));
  }
}

/**
 * The id of the entry an item of the journal is of, by its key (an entry's item: its id; a notice:
 * after its item's key; a table of what the session loaded: before its kind); undefined for a key of
 * no entry of the session's own (a lane's, one being written, a gap, this window's own).
 */
export function entryIdOfItemKey(key: string): string | undefined {
  const item = key.replace(/#notice\d+$/, "");
  if (/^(lane|lane-live|live|gap|help|doc):/.test(item)) {
    return undefined;
  } else {
    return item.replace(/:(commands|loaded|changed)$/, "");
  }
}

/** A notice an item brings after it (an answer's cache miss or dropped reasoning, a summary's bill). */
export type ItemNotice = { level: "warning" | "dim"; text: string };

/**
 * The notices an item brings, measured against the scan of what came before it; the scan moves on
 * with it. A warming joined to the line before it moves the scan the same way (afterWarming).
 */
export function scanItem(scan: NoticeScan, item: TranscriptItem): { scan: NoticeScan; notices: ItemNotice[] } {
  switch (item.kind) {
    case "message": {
      if (item.message.role === "assistant" && item.lane === undefined) {
        return assistantNotices(scan, item.message);
      } else {
        return { scan, notices: [] }; // only the session's own answers are measured (a lane's are its subagent's requests)
      }
    }
    case "compaction":
    case "branch": {
      // the context changed on purpose: the next prompt is new, not billed again
      const notice = summaryNotice(item.kind, item.usage);
      return { scan: { ...(scan.dropped !== undefined ? { dropped: scan.dropped } : {}) }, notices: notice !== undefined ? [notice] : [] };
    }
    case "notice":
      return { scan: item.warm !== undefined ? afterWarming(scan, item.warm.entry) : scan, notices: [] };
    case "gap":
      // what came before the next answer is not loaded: it is not measured against a guess
      return { scan: {}, notices: [] };
    case "custom": {
      // what of the next answer's request's prefix changed: the causes of its miss, if it misses
      const change = item.customType === ENTRY_TYPES.prefixChange.type ? readEntry(ENTRY_TYPES.prefixChange, item.data) : undefined;
      return { scan: change?.ok === true ? withPrefixChange(scan, change.value) : scan, notices: [] };
    }
    case "local":
    case "document":
      return { scan, notices: [] };
    default:
      throw new Error(`unknown transcript item: ${JSON.stringify(item satisfies never)}`);
  }
}
