// The transcripts of the session's `claude` subagents: every line Claude writes and every message
// harness sends it, as they come, into ~/.harness/hub/claude/<session>.jsonl (Claude's documented
// stream-json, not its internal files; its partial messages are not kept: they are whole in the
// next line) and into the session's live ClaudeTranscript, whose changed entries and streamed
// message's pieces go to the clients. A transcript not live (a client opened it after a restart) is
// read back from its log.
//
// A foreground run's entries are its caller's transcript's too: each new entry of it (not the
// caller's instruction, which the caller's call shows) gets a `harness_lane` line naming the caller's
// entry that is last when it comes, and its changes go out with its lane.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { ClaudeTranscript, claudeLogPath, type ClaudeInputLine, type ClaudeLaneLine, type TranscriptEntry } from "#protocol/claude-transcript.ts";
import type { SubagentEntriesChange } from "#protocol/hap.ts";
import type { Lane } from "#protocol/state.ts";

export type TranscriptPublisher = (session: string, change: SubagentEntriesChange) => void;

/** A foreground run's lane, and the caller's entry that is last now. */
export type LaneBinding = Lane & { after: () => string | null };

export class ClaudeTranscripts {
  private readonly dir: string;
  private readonly publish: TranscriptPublisher;
  private readonly live = new Map<string, ClaudeTranscript>();

  /** `dir`: where the transcripts are kept (~/.harness/hub/claude). */
  constructor(dir: string, publish: TranscriptPublisher) {
    this.dir = dir;
    this.publish = publish;
  }

  private log(session: string): string {
    return claudeLogPath(this.dir, session);
  }

  private keep(session: string, raw: string): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    appendFileSync(this.log(session), `${raw}\n`, { mode: 0o600 });
  }

  /** A session's transcript: the live one, or read back from its log (empty without one). */
  get(session: string): ClaudeTranscript {
    const known = this.live.get(session);
    if (known !== undefined) {
      return known;
    } else {
      const path = this.log(session);
      const transcript = existsSync(path) ? ClaudeTranscript.fromLog(readFileSync(path, "utf8")) : new ClaudeTranscript();
      this.live.set(session, transcript);
      return transcript;
    }
  }

  /** One line of a session (Claude's, or what harness sent it): kept, and its changes published; `lane`: a foreground run's. */
  record(session: string, line: { type: string } | ClaudeInputLine, raw?: string, lane?: LaneBinding): void {
    // what the log has so far first (a continued subagent's earlier runs), then this line
    const transcript = this.get(session);
    if (line.type !== "stream_event") {
      this.keep(session, raw ?? JSON.stringify(line));
    } else {
      // a piece of a message that comes whole next: shown, not kept
    }
    const change = transcript.push(line);
    const callerInput = line.type === "harness_input" && (line as ClaudeInputLine).from === "caller";
    if (lane !== undefined && !callerInput) {
      const { after: last, ...own } = lane;
      const after = last();
      for (const id of change.created) {
        const anchor: ClaudeLaneLine = { type: "harness_lane", entry: id, after, lane: own };
        this.keep(session, JSON.stringify(anchor));
        transcript.push(anchor);
      }
    } else {
      // not a foreground run's, or the caller's instruction (its call shows it)
    }

    const entries = change.changed.map((id) => transcript.entry(id)).filter((entry): entry is TranscriptEntry => entry !== undefined);
    const stream = ((): Pick<SubagentEntriesChange, "streaming" | "delta"> => {
      switch (change.stream?.kind) {
        case undefined:
          return {};
        case "start":
          return { streaming: transcript.streaming ?? null };
        case "delta":
          return { delta: change.stream.delta };
        case "end":
          return { streaming: null };
        default:
          throw new Error(`unknown stream change: ${JSON.stringify(change.stream satisfies never)}`);
      }
    })();
    const laneEntries = entries.filter((entry) => transcript.laneOf(entry.id) !== undefined);
    const own = lane !== undefined ? { session: lane.session, profile: lane.profile, color: lane.color } : laneEntries.map((entry) => transcript.laneOf(entry.id)).find((found) => found !== undefined);
    if (own === undefined) {
      if (entries.length > 0 || change.stream !== undefined) {
        this.publish(session, { entries, ...stream });
      } else {
        // nothing a client draws changed
      }
    } else {
      // the lane's entries and streamed message are the caller's too; the rest (its instruction) the subagent's alone
      const plain = entries.filter((entry) => transcript.laneOf(entry.id) === undefined);
      if (plain.length > 0) {
        this.publish(session, { entries: plain });
      } else {
        // all of them are the lane's
      }
      if (laneEntries.length > 0 || change.stream !== undefined) {
        this.publish(session, { entries: laneEntries, ...stream, lane: own });
      } else {
        // nothing of the lane changed
      }
    }
  }
}
