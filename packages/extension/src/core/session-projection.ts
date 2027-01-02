// The model's context is a projection of the operator's transcript (AGENTS.md; docs/architecture.md,
// The model's context): each entry of the session's journal is shown to the model as it is, as a
// session event, or not at all when it is the interface's alone — by the table below, in one place.
// It runs in the `context` event, after magic-context's handler (pi's order: extensions loaded from
// paths before inline ones), on the request's messages as magic-context left them, and reads the
// journal's branch for what those messages no longer hold:
//
// - an answer cut off (esc, a provider's error, a lost connection, the agent stopped: `aborted` or
//   `error`, which pi drops from every request) becomes `<session-event kind="answer-cut-off">` at its
//   place, quoting what had come; an attempt pi retried with nothing written is shown to nobody;
// - a change of model or thinking level (pi's `model_change` and `thinking_level_change`, state only)
//   becomes `<session-event kind="model-changed">`, both changed by one action one event;
// - a call its agent stopped in (no result on the branch) gets a result of its own: its command's log
//   and the line of the agent's stop, which its caller reads (session-projection's orphans);
// - what the runs work with changed (`harness-inventory` whose problems changed: an instruction file,
//   a tool, a server not loaded, or loaded again) becomes `<session-event kind="resources-changed">`;
//   one recorded before the branch's first message stands before it;
// - a run refused (`harness-run-refused`: harness's own instructions were not its system prompt)
//   becomes `<session-event kind="run-refused">`, and the empty answer its stop left is shown to nobody.
//
// An event stands at its entry's place in the chronology and reads the same on every request, so the
// request's prefix never changes. Events are records in the user's role; only those harness inserts
// count (the rule against forgery is the instruction sets'). Events before the first message the
// request holds of the branch (what magic-context summarised) are not shown.

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { customData, ENTRY_TYPES, isCustom } from "#protocol/documents/entries.ts";
import type { FinishedEntryData } from "../presentation/modes.ts";
import { outputOfCall } from "../tasks/output-get.ts";
import type { OutputStores } from "../tasks/output-stores.ts";
import { inventoryRows, type InventoryEntryData } from "#protocol/inventory.ts";
import { toYaml } from "./yaml.ts";
import { promptText } from "./interrupts.ts";

/** How an entry of the journal reaches the model. */
export type Projection = "as it is" | "a session event" | "the interface's alone";

/** pi's entries, by their type; a message by its role below, a custom entry by its customType. */
export const ENTRY_PROJECTION: Record<SessionEntry["type"], Projection> = {
  message: "as it is",
  custom_message: "as it is",
  compaction: "as it is",
  branch_summary: "as it is",
  // pi applies it; one that omits an attempt pi retried with something written is a session event
  context_edit: "as it is",
  model_change: "a session event",
  thinking_level_change: "a session event",
  usage: "the interface's alone",
  label: "the interface's alone",
  session_info: "the interface's alone",
  custom: "the interface's alone",
};

/** A message entry by its role (pi's AgentMessage); an answer cut off is a session event. */
export const MESSAGE_PROJECTION: Record<AgentMessage["role"], Projection> = {
  user: "as it is",
  assistant: "as it is",
  toolResult: "as it is",
  system: "as it is",
  custom: "as it is",
  bashExecution: "as it is",
  branchSummary: "as it is",
  compactionSummary: "as it is",
};

/** harness's custom entries (never the model's: pi keeps them out of every request), each by name. */
export const CUSTOM_PROJECTION: Record<string, Projection> = {
  ...Object.fromEntries(Object.values(ENTRY_TYPES).map((def): [string, Projection] => [def.type, "the interface's alone"])),
  // what the runs work with: its problems that changed
  [ENTRY_TYPES.inventory.type]: "a session event",
  [ENTRY_TYPES.refused.type]: "a session event",
};

/** Another extension's custom entry (magic-context's, codemode's store): its own state, never the model's. */
export const OTHER_CUSTOM: Projection = "the interface's alone";

/** How an entry reaches the model, by the tables; a kind without a row is an error. */
export function projectionOf(entry: { type: string; customType?: unknown; message?: unknown }): Projection {
  const byType = (ENTRY_PROJECTION as Record<string, Projection | undefined>)[entry.type];
  if (byType === undefined) {
    throw new Error(`session projection: no row for a journal entry of type ${JSON.stringify(entry.type)}`);
  } else if (entry.type === "message") {
    const message = entry.message as { role?: unknown; stopReason?: unknown } | undefined;
    const byRole = (MESSAGE_PROJECTION as Record<string, Projection | undefined>)[String(message?.role)];
    if (byRole === undefined) {
      throw new Error(`session projection: no row for a message of role ${JSON.stringify(message?.role)}`);
    } else {
      return message?.role === "assistant" && cutOff(message) ? "a session event" : byRole;
    }
  } else if (entry.type === "custom") {
    return CUSTOM_PROJECTION[String(entry.customType)] ?? OTHER_CUSTOM;
  } else {
    return byType;
  }
}

/** Why an answer was cut off: whole statements, read without a dictionary. */
export type CutReason = "stopped-by-the-operator" | "provider-error" | "connection-lost" | "agent-stopped";

/**
 * A provider's error that is a lost connection: the network and transport failures and the streams
 * ended early of pi's retry patterns (pi-ai src/utils/retry.ts, RETRYABLE_PROVIDER_ERROR_PATTERN: its
 * "Network, proxy, and fetch transport failures", WebSocket and "Premature stream endings" groups).
 */
const CONNECTION_LOST = new RegExp(
  [
    "network.?error",
    "connection.?error",
    "connection.?refused",
    "connection.?lost",
    "connection.?closed",
    "other side closed",
    "fetch failed",
    "request to \\S+ failed, reason:",
    "getaddrinfo",
    "(?<![a-z0-9_])(?:ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE)(?![a-z0-9_])",
    "connection reset by peer",
    "ENOTFOUND",
    "EAI_AGAIN",
    "upstream.?connect",
    "reset before headers",
    "socket hang up",
    "socket connection was closed",
    "timed? out",
    "timeout",
    "terminated",
    "websocket.?closed",
    "websocket.?error",
    "ended without",
    "stream ended before",
    "http2 request did not get a response",
  ].join("|"),
  "i",
);

type Block = { type?: unknown; text?: unknown; thinking?: unknown; redacted?: unknown; name?: unknown; id?: unknown; arguments?: unknown };
type Answer = { role?: unknown; content?: unknown; stopReason?: unknown; errorMessage?: unknown; timestamp?: unknown };

function cutOff(message: { stopReason?: unknown }): boolean {
  return message.stopReason === "aborted" || message.stopReason === "error";
}

function blocksOf(message: Answer): Block[] {
  return Array.isArray(message.content) ? (message.content as Block[]) : [];
}

/** What of an answer had come, in order: its thinking, text and calls, each quoted; empty ones left out. */
function quotes(message: Answer): string[] {
  return blocksOf(message).flatMap((block): string[] => {
    if (block.type === "thinking" && block.redacted !== true && typeof block.thinking === "string" && block.thinking !== "") {
      return [`<your-thinking>${block.thinking}</your-thinking>`];
    } else if (block.type === "text" && typeof block.text === "string" && block.text !== "") {
      return [`<your-text>${block.text}</your-text>`];
    } else if (block.type === "toolCall") {
      return [`<your-tool-call name="${String(block.name ?? "")}">${JSON.stringify(block.arguments ?? {})}</your-tool-call>`];
    } else {
      return []; // nothing written: an empty block, a redacted thinking
    }
  });
}

/** Whether an answer had written anything (its thinking, text or a call). */
export function wroteAnything(message: Answer): boolean {
  return quotes(message).length > 0;
}

/** The reason of an answer cut off; `byAgent`: the agent stopped as its run ended (harness-finished `stopped`). */
export function cutReason(message: Answer, byAgent: boolean): CutReason {
  if (message.stopReason === "aborted") {
    return byAgent ? "agent-stopped" : "stopped-by-the-operator";
  } else if (CONNECTION_LOST.test(String(message.errorMessage ?? ""))) {
    return "connection-lost";
  } else {
    return "provider-error";
  }
}

/** `<session-event kind="answer-cut-off">`: what had come, in order, then the error (a provider's, a connection's). */
export function answerCutOffEvent(message: Answer, reason: CutReason): string {
  const error = reason === "provider-error" || reason === "connection-lost" ? String(message.errorMessage ?? "") : "";
  const inside = [...quotes(message), ...(error !== "" ? [`<error>${error}</error>`] : [])];
  const open = `<session-event kind="answer-cut-off" reason="${reason}"`;
  return inside.length > 0 ? `${open}>\n${inside.join("\n")}\n</session-event>` : `${open} />`;
}

/**
 * `<session-event kind="resources-changed">` for an inventory entry: the problems it added (not
 * loaded) and removed (loaded again); undefined when its problems are those of the entry before it.
 */
export function resourcesChangedEvent(entry: InventoryEntryData): string | undefined {
  const problems = (rows: { what: string; name: string }[]): string[] => rows.filter((row) => row.what === "problem").map((row) => row.name);
  const { added, removed } =
    entry.shown === "changes" ? { added: problems(entry.added ?? []), removed: problems(entry.removed ?? []) } : { added: problems(inventoryRows(entry.inventory)), removed: [] };
  if (added.length === 0 && removed.length === 0) {
    return undefined; // the same problems, or none
  } else {
    const inside = [...added.map((problem) => `<not-loaded>${problem}</not-loaded>`), ...removed.map((problem) => `<loaded-again>${problem}</loaded-again>`)];
    return `<session-event kind="resources-changed">\n${inside.join("\n")}\n</session-event>`;
  }
}

/** `<session-event kind="run-refused">`: why the run did not start. */
export function runRefusedEvent(reason: string): string {
  return `<session-event kind="run-refused">\n<error>${reason}</error>\n</session-event>`;
}

/** `<session-event kind="model-changed">`: model references `provider/id:level`. */
export function modelChangedEvent(previous: string, next: string): string {
  return `<session-event kind="model-changed" previous_model="${previous}" new_model="${next}" />`;
}

/** A call of an answer that has no result on the branch nor in the request: its agent stopped in it. */
export type Orphan = { id: string; name: string; arguments: unknown; answeredAt: number };

/**
 * An orphan call's result: a command's (bash's, a command task's) the line of the agent's stop, then
 * its output as the session's store keeps it (tasks/output-get.ts `outputOfCall`: its last lines); any
 * other call, or one whose output is not kept, that line alone.
 */
export function orphanResult(outputs: OutputStores, orphan: Orphan): string {
  const line = promptText("agent_stopped");
  const command = (orphan.arguments as { command?: unknown } | undefined)?.command;
  const ranCommand = orphan.name === "bash" || (orphan.name === "task_start" && typeof command === "object" && command !== null);
  const output = ranCommand ? outputOfCall(outputs, orphan.id) : undefined;
  return output !== undefined ? `${line}\n\n${toYaml(output)}` : line;
}

/** The event a session event stands for, at its entry's place on the branch. */
type Placed = { at: number; message: AgentMessage };

function eventMessage(text: string, timestamp: number): AgentMessage {
  return { role: "user", content: [{ type: "text", text }], timestamp } as AgentMessage;
}

function entryTime(entry: SessionEntry): number {
  return Date.parse(entry.timestamp);
}

/** A message's place on the branch: user, assistant and result messages keep their role and time (a result its call too). */
function anchorKey(message: { role?: unknown; timestamp?: unknown; toolCallId?: unknown }): string | undefined {
  const role = message.role;
  if ((role === "user" || role === "assistant" || role === "toolResult") && typeof message.timestamp === "number") {
    return `${role}:${message.timestamp}${role === "toolResult" ? `:${String(message.toolCallId)}` : ""}`;
  } else {
    return undefined; // a custom message's time is its entry's only once read again: no place of its own
  }
}

/**
 * The branch read once: its events from `from` on, whether the answer at a place was cut by the
 * agent's stop, and the places of the empty answers refused runs left (shown to nobody).
 */
type BranchView = { events: Placed[]; byAgent: (at: number) => boolean; refusedAnswers: ReadonlySet<number> };

function readBranch(branch: readonly SessionEntry[], listed: ReadonlySet<number>, from: number): BranchView {
  const omitted = new Set<string>();
  const finished: { at: number; byAgent: boolean }[] = [];
  branch.forEach((entry, at) => {
    projectionOf(entry); // every kind has its row
    if (entry.type === "context_edit" && entry.replacement === null) {
      omitted.add(entry.targetId);
    } else if (isCustom(ENTRY_TYPES.finished, entry)) {
      finished.push({ at, byAgent: customData<FinishedEntryData>(ENTRY_TYPES.finished, entry)?.stopped === "agent" });
    } else {
      // read below, or nothing the projection reads
    }
  });
  const byAgent = (at: number): boolean => finished.find((end) => end.at > at)?.byAgent ?? false;

  const events: Placed[] = [];
  const refusedAnswers = new Set<number>();
  let refused = false;
  let refusal: Placed | undefined;
  // an event recorded before the branch's first message stands before it, when the request holds it
  const firstMessage = branch.findIndex((entry) => entry.type === "message");
  const shows = (at: number): boolean => at >= from || (firstMessage >= 0 && from === firstMessage);
  let model: string | undefined;
  let level: string | undefined;
  let shown: string | undefined;
  let group: number | undefined;
  const closeGroup = (): void => {
    if (group !== undefined && model !== undefined) {
      const reference = `${model}:${level ?? "off"}`;
      if (shown !== undefined && shown !== reference && group >= from) {
        events.push({ at: group, message: eventMessage(modelChangedEvent(shown, reference), entryTime(branch[group] as SessionEntry)) });
      } else {
        // the session's first model, the same again, or before what the request holds
      }
      shown = reference;
    } else {
      // no change, or no model yet
    }
    group = undefined;
  };
  branch.forEach((entry, at) => {
    if (entry.type === "model_change") {
      model = `${entry.provider}/${entry.modelId}`;
      group = at;
    } else if (entry.type === "thinking_level_change") {
      level = entry.thinkingLevel;
      group = at;
    } else if (isCustom(ENTRY_TYPES.inventory, entry)) {
      const data = customData<InventoryEntryData>(ENTRY_TYPES.inventory, entry);
      const text = data !== undefined ? resourcesChangedEvent(data) : undefined;
      if (text !== undefined && shows(at)) {
        events.push({ at, message: eventMessage(text, entryTime(entry)) });
      } else {
        // no problem changed, a format this harness does not read, or before what the request holds
      }
    } else if (isCustom(ENTRY_TYPES.refused, entry)) {
      refused = true;
      const data = customData<{ reason: string }>(ENTRY_TYPES.refused, entry);
      if (data !== undefined && shows(at)) {
        refusal = { at, message: eventMessage(runRefusedEvent(data.reason), entryTime(entry)) };
      } else {
        // a format this harness does not read, or before what the request holds
      }
    } else if (entry.type === "message" || entry.type === "custom_message") {
      closeGroup();
      const message = entry.type === "message" ? (entry.message as Answer) : undefined;
      // a refusal is written as its run starts, before the message the run was to answer: told after it
      if (refusal !== undefined) {
        events.push(message?.role === "assistant" ? refusal : { at: at + 0.5, message: refusal.message });
        refusal = undefined;
      } else {
        // no refusal waiting
      }
      // a refusal is written at the run's start, before its prompt's message: the answer after it is the run's
      const refusedAnswer = refused && message?.role === "assistant" && cutOff(message) && !wroteAnything(message);
      refused = refused && message?.role !== "assistant";
      if (refusedAnswer) {
        refusedAnswers.add(at); // the run-refused event tells it
      } else if (message?.role === "assistant" && cutOff(message) && at >= from && !listed.has(at)) {
        // not in the request: pi retried it (omitted), or magic-context left it out
        if (omitted.has(entry.id) && !wroteAnything(message)) {
          // an attempt retried with nothing written: shown to nobody
        } else {
          events.push({ at, message: eventMessage(answerCutOffEvent(message, cutReason(message, byAgent(at))), entryTime(entry)) });
        }
      } else {
        // as it is, in the request, or before what the request holds
      }
    } else {
      // not a change of the model, nor a message
    }
  });
  closeGroup();
  if (refusal !== undefined) {
    events.push(refusal); // its run's message not written yet
  } else {
    // every refusal placed
  }
  return { events: events.sort((a, b) => a.at - b.at), byAgent, refusedAnswers };
}

/** The place of each message of the request on the branch (undefined: none of its own). */
function placesOf(messages: readonly AgentMessage[], branch: readonly SessionEntry[]): (number | undefined)[] {
  const anchors = new Map<string, number>();
  branch.forEach((entry, at) => {
    const key = entry.type === "message" ? anchorKey(entry.message as { role?: unknown }) : undefined;
    if (key !== undefined && !anchors.has(key)) {
      anchors.set(key, at);
    } else {
      // no place, or a copy
    }
  });
  return messages.map((message) => {
    const key = anchorKey(message as { role?: unknown });
    return key !== undefined ? anchors.get(key) : undefined;
  });
}

/** The calls of the request's answers that have no result in it nor on the branch: their agent stopped in them. */
export function orphanCalls(messages: readonly AgentMessage[], branch: readonly SessionEntry[]): Orphan[] {
  const answered = new Set<string>();
  for (const entry of branch) {
    if (entry.type === "message" && entry.message.role === "toolResult") {
      answered.add(entry.message.toolCallId);
    } else {
      // not a result
    }
  }
  for (const message of messages) {
    if (message.role === "toolResult") {
      answered.add(message.toolCallId);
    } else {
      // not a result
    }
  }
  return messages.flatMap((message): Orphan[] => {
    const answer = message as Answer;
    if (answer.role === "assistant" && !cutOff(answer)) {
      return blocksOf(answer)
        .filter((block) => block.type === "toolCall" && !answered.has(String(block.id)))
        .map((block) => ({ id: String(block.id), name: String(block.name), arguments: block.arguments, answeredAt: typeof answer.timestamp === "number" ? answer.timestamp : 0 }));
    } else {
      return []; // no calls that ran: a cut answer's are quoted
    }
  });
}

/**
 * The request's messages as the model sees the session: `messages` (magic-context's) with the events
 * of the branch at their places, each answer cut off quoted in its event, and each orphan call's
 * result (`orphanResults`: its text by the call's id — every orphan of orphanCalls has one). The same
 * messages and branch give the same projection.
 */
export function projectSession(messages: readonly AgentMessage[], branch: readonly SessionEntry[], orphanResults: ReadonlyMap<string, string>): AgentMessage[] {
  const places = placesOf(messages, branch);
  const from = places.find((place) => place !== undefined);
  if (from === undefined) {
    return [...messages]; // nothing of the branch in the request: nothing to place events against
  } else {
    const listed = new Set(places.filter((place): place is number => place !== undefined));
    const view = readBranch(branch, listed, from);
    const orphans = new Map<AgentMessage, Orphan[]>();
    for (const orphan of orphanCalls(messages, branch)) {
      const answer = messages.find((message) => message.role === "assistant" && blocksOf(message as Answer).some((block) => block.type === "toolCall" && block.id === orphan.id));
      if (answer !== undefined) {
        orphans.set(answer, [...(orphans.get(answer) ?? []), orphan]);
      } else {
        throw new Error(`session projection: the orphan call ${orphan.id} has no answer in the request`);
      }
    }

    const out: AgentMessage[] = [];
    const events = [...view.events];
    const cutCalls = new Set<string>();
    let waiting: Orphan[] = [];
    const flushOrphans = (): void => {
      for (const orphan of waiting) {
        const text = orphanResults.get(orphan.id);
        if (text === undefined) {
          throw new Error(`session projection: no result for the orphan call ${orphan.id}`);
        } else {
          out.push({ role: "toolResult", toolCallId: orphan.id, toolName: orphan.name, content: [{ type: "text", text }], isError: true, timestamp: orphan.answeredAt } as AgentMessage);
        }
      }
      waiting = [];
    };
    const flushEvents = (before: number): void => {
      while (events.length > 0 && (events[0] as Placed).at < before) {
        out.push((events.shift() as Placed).message);
      }
    };

    messages.forEach((message, index) => {
      const place = places[index];
      if (message.role === "toolResult") {
        // a call's result stays with its call: events wait until its answer's results are all in
        if (cutCalls.has(message.toolCallId)) {
          // the result of a call of an answer cut off: the answer is quoted, nothing of it ran
        } else {
          out.push(message);
        }
      } else {
        flushOrphans();
        if (place !== undefined) {
          flushEvents(place);
        } else {
          // no place of its own: it stays where magic-context put it
        }
        const answer = message as Answer;
        if (place !== undefined && view.refusedAnswers.has(place)) {
          // the empty answer of a run refused: its event tells it
        } else if (answer.role === "assistant" && cutOff(answer)) {
          for (const block of blocksOf(answer)) {
            if (block.type === "toolCall") {
              cutCalls.add(String(block.id));
            } else {
              // quoted only
            }
          }
          const text = answerCutOffEvent(answer, cutReason(answer, place !== undefined && view.byAgent(place)));
          out.push(eventMessage(text, typeof answer.timestamp === "number" ? answer.timestamp : 0));
        } else {
          out.push(message);
          waiting = orphans.get(message) ?? [];
        }
      }
    });
    flushOrphans();
    flushEvents(Number.POSITIVE_INFINITY);
    return out;
  }
}
