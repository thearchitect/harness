// A session read from its journal, without its agent (the hub's journal_read): its HarnessState and
// its view as far as its entries tell them, so a tab shows its tasks, its mode and its footer before
// its agent starts. The agent's own snapshot replaces them when it comes.

import { customData, ENTRY_TYPES, isCustom, type EntryDef } from "./documents/entries.ts";
import type { ModelRefEntry, TaskEntryData } from "./entry-types.ts";
import type { SessionView } from "./hap.ts";
import { readRunMode } from "./modes.ts";
import { initialHarnessState, type HarnessState } from "./state.ts";
import { taskEnded, type Task } from "./tasks.ts";

/** An entry as a session file holds it (pi's SessionEntry): its fields are read by name. */
export type StoredEntry = { type: string };

type Cost = { cost?: { total?: number } };

/** An entry's field, as the file holds it. */
function field(entry: StoredEntry | undefined, name: string): unknown {
  return entry !== undefined ? (entry as unknown as Record<string, unknown>)[name] : undefined;
}

/**
 * What a session's entries cost: the answers, the tools' own requests, the summaries of branches and
 * compactions.
 */
export function sessionCost(entries: readonly StoredEntry[]): number {
  let cost = 0;
  for (const entry of entries) {
    if (entry.type === "message") {
      const message = field(entry, "message") as { role?: string; usage?: Cost } | undefined;
      if (message?.role === "assistant" || (message?.role === "toolResult" && message.usage !== undefined)) {
        cost += message.usage?.cost?.total ?? 0;
      } else {
        // user and custom messages cost nothing
      }
    } else if ((entry.type === "branch_summary" || entry.type === "compaction") && field(entry, "usage") !== undefined) {
      cost += (field(entry, "usage") as Cost).cost?.total ?? 0;
    } else {
      // other entries cost nothing
    }
  }
  return cost;
}

/** The data of the last custom entry of a type, read through its format (documents/entries.ts). */
export function lastData<T>(entries: readonly StoredEntry[], def: EntryDef): T | undefined {
  return customData<T>(def, entries.findLast((candidate) => isCustom(def, candidate)));
}

/**
 * The session's HarnessState from its entries: madness, the mode of its last run (SIMPLE of an
 * earlier harness read as BUILD; its `harness-variant` entries not read), the
 * reference it follows, its tasks (each by its last record, the newest first). A command recorded as
 * running ended with the agent that ran it: shown stopped by the session, as its agent records it
 * when it starts again; a subagent goes on (its agent follows it again).
 */
export function storedState(entries: readonly StoredEntry[]): HarnessState {
  const initial = initialHarnessState();
  const mode = lastData<{ mode?: unknown }>(entries, ENTRY_TYPES.mode)?.mode;
  const ref = lastData<ModelRefEntry>(entries, ENTRY_TYPES.modelRef);
  const tasks = new Map<string, Task>();
  for (const entry of entries) {
    const data = customData<TaskEntryData>(ENTRY_TYPES.task, entry);
    if (data !== undefined) {
      const { task } = data;
      tasks.set(task.id, task.kind === "command" && !taskEnded(task) ? { ...task, state: "stopped", stoppedBy: "session" } : task);
    } else {
      // not a task's record
    }
  }
  return {
    ...initial,
    madness: lastData<{ enabled?: unknown }>(entries, ENTRY_TYPES.madness)?.enabled === true,
    instructions: lastData<{ name: string }>(entries, ENTRY_TYPES.instructions)?.name ?? initial.instructions,
    mode: readRunMode(mode) ?? "plan",
    ...(ref?.ref !== undefined && ref.resolved !== undefined ? { model: { ref: ref.ref, resolved: ref.resolved } } : {}),
    tasks: [...tasks.values()].sort((a, b) => b.startedAt - a.startedAt || Number(b.id.slice(1)) - Number(a.id.slice(1))),
  };
}

/**
 * The session's view from its entries: its model and thinking level (the last changes of them), its
 * name, what it cost and the context its last answer took; its leaf, the branch's last own entry
 * (a lane's entries are its caller's); idle, nothing queued. How full the context is needs the
 * model's window, which only the agent knows: not said.
 */
export function storedSession(entries: readonly StoredEntry[], session: { sessionId: string; cwd: string; sessionFile?: string }): SessionView {
  const model = entries.findLast((entry) => entry.type === "model_change");
  const thinking = entries.findLast((entry) => entry.type === "thinking_level_change");
  const name = entries.findLast((entry) => entry.type === "session_info");
  const answer = entries.findLast((entry) => entry.type === "message" && (field(entry, "message") as { role?: string } | undefined)?.role === "assistant");
  const tokens = (field(answer, "message") as { usage?: { totalTokens?: number } } | undefined)?.usage?.totalTokens;
  const named = field(name, "name");
  const sessionName = typeof named === "string" && named.trim() !== "" ? named.trim() : undefined;
  const level = field(thinking, "thinkingLevel");
  const leaf = field(
    entries.findLast((entry) => field(entry, "lane") === undefined),
    "id",
  );
  return {
    sessionId: session.sessionId,
    ...(session.sessionFile !== undefined ? { sessionFile: session.sessionFile } : {}),
    ...(sessionName !== undefined ? { sessionName } : {}),
    cwd: session.cwd,
    leaf: typeof leaf === "string" ? leaf : null,
    ...(model !== undefined ? { model: { provider: String(field(model, "provider")), id: String(field(model, "modelId")) } } : {}),
    thinkingLevel: typeof level === "string" ? level : "off",
    activity: "idle",
    queue: { steering: [] },
    usage: { costUsd: sessionCost(entries), ...(tokens !== undefined ? { contextTokens: tokens } : {}) },
  };
}
