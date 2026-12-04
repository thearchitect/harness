// A subagent's task in the foreground (the operator asked for it): its child's messages are drawn
// in the caller's transcript as they come. Its records go to the caller's clients (`harness_lane`: the message being written,
// each message as it ends with its key, its tool calls' progress); each message is anchored after
// the caller's entry that is last when it comes (`harness-lane` entries, protocol/lanes.ts), so the
// caller's transcript reads the same later. The caller's task text stays in its call: the lane
// begins after it.

import { statSync } from "node:fs";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyDelta, type Delta, type StreamedMessage } from "#protocol/delta.ts";
import { LANE_ENTRY, laneKey, laneMessages, type LaneAnchor } from "#protocol/lanes.ts";
import type { Lane } from "#protocol/state.ts";
import type { ChildRecord } from "../host.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";

/** One of a foreground run's records for the caller's clients; `key`: an ended message's item. */
export type LaneRecord = { lane: Lane; record: ChildRecord; key?: string };

export type LanePublish = (record: LaneRecord) => void;

/** Child sessions' branches read last, by file (a snapshot and its pages read them one after another). */
const READ = new Map<string, { mtime: number; branch: readonly { id: string; type: string }[] }>();
const READ_KEPT = 8;

/** A subagent session's branch as its file holds it now; undefined: no such file. */
export function laneBranch(file: string): readonly { id: string; type: string }[] | undefined {
  let mtime: number;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {
    return undefined; // not written yet, or gone
  }
  const known = READ.get(file);
  const branch = known !== undefined && known.mtime === mtime ? known.branch : SessionManager.open(file).getBranch();
  READ.delete(file);
  READ.set(file, { mtime, branch });
  for (const old of [...READ.keys()].slice(0, Math.max(0, READ.size - READ_KEPT))) {
    READ.delete(old);
  }
  return branch;
}

/** The messages a child session's branch holds now (none when it has no file yet). */
function messagesIn(file: string): number {
  return laneMessages(laneBranch(file) ?? []).length;
}

export class ForegroundLane {
  readonly lane: Lane;
  private readonly file: string;
  private readonly pi: ExtensionAPI;
  private readonly ctx: ExtensionContext;
  private readonly publish: LanePublish;
  /** The child's messages so far: the next one's place. */
  private count: number;
  private instructed = false;
  /** The caller's entry the last anchor names; undefined: none written yet. */
  private anchoredAfter: string | null | undefined;
  /** The message the child is writing now (the caller's snapshot shows it). */
  streaming: StreamedMessage | undefined;

  constructor(lane: Lane, file: string | undefined, deps: { pi: ExtensionAPI; ctx: ExtensionContext; publish: LanePublish }) {
    if (file === undefined) {
      throw new Error(`subagent session ${lane.session} has no session file: its run cannot be drawn in the foreground`);
    } else {
      this.lane = lane;
      this.file = file;
      this.pi = deps.pi;
      this.ctx = deps.ctx;
      this.publish = deps.publish;
      this.count = messagesIn(file);
    }
  }

  /** The caller's last entry, its anchors aside (they name what comes after it). */
  private callerLast(): string | null {
    let id = this.ctx.sessionManager.getLeafId();
    for (;;) {
      const entry = id !== null && id !== undefined ? this.ctx.sessionManager.getEntry(id) : undefined;
      if (entry?.type === "custom" && entry.customType === LANE_ENTRY) {
        id = entry.parentId;
      } else {
        return id ?? null;
      }
    }
  }

  record(record: ChildRecord): void {
    const message = record.message as StreamedMessage | undefined;
    switch (record.type) {
      case "message_start":
        if (message?.role === "assistant") {
          this.streaming = message;
          this.publish({ lane: this.lane, record });
        } else {
          // other messages arrive whole at their end
        }
        break;
      case "message_update":
        if (this.streaming !== undefined) {
          this.streaming = applyDelta(this.streaming, record.assistantMessageEvent as Delta | undefined);
          this.publish({ lane: this.lane, record });
        } else {
          // only the assistant streams
        }
        break;
      case "message_end": {
        const at = this.count;
        this.count += 1;
        if (message?.role === "assistant") {
          this.streaming = undefined;
        } else {
          // a user, tool or custom message
        }
        if (!this.instructed) {
          // the caller's instruction (and the hidden context before it): its call shows it
          this.instructed = message?.role === "user";
        } else {
          this.anchor(at);
          this.publish({ lane: this.lane, record, key: laneKey(this.lane.session, at) });
        }
        break;
      }
      case "tool_execution_start":
      case "tool_execution_update":
      case "tool_execution_end":
        this.publish({ lane: this.lane, record });
        break;
      default:
        break; // the child's other records are its own
    }
  }

  /** Anchors the message at `at` after the caller's last entry, unless the last anchor names it already. */
  private anchor(at: number): void {
    const after = this.callerLast();
    if (after !== this.anchoredAfter) {
      this.anchoredAfter = after;
      this.pi.appendEntry<LaneAnchor>(LANE_ENTRY, writeEntry(ENTRY_TYPES.lane, { lane: this.lane, file: this.file, at, after }));
    } else {
      // it follows the lane's previous message
    }
  }

  /** The run ended: later messages of the child session are not this lane's. */
  end(): void {
    this.streaming = undefined;
    if (this.anchoredAfter !== undefined) {
      this.pi.appendEntry<LaneAnchor>(LANE_ENTRY, writeEntry<LaneAnchor>(ENTRY_TYPES.lane, { lane: this.lane, file: this.file, at: this.count, end: true }));
    } else {
      // nothing was drawn
    }
  }
}
