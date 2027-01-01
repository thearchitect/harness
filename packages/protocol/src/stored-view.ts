// A session read from its journal, without its agent (the hub's journal_read): its HarnessState and
// its view as far as its entries tell them, so a tab shows its tasks, its mode and its footer before
// its agent starts. The agent's own snapshot replaces them when it comes. One fold over the branch's
// entries (StoredFold), taken in order: a client streams its branch through it without keeping it.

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

/** What an entry costs: an answer, a tool's own request, the summary of a branch or a compaction. */
function entryCost(entry: StoredEntry): number {
  if (entry.type === "message") {
    const message = field(entry, "message") as { role?: string; usage?: Cost } | undefined;
    if (message?.role === "assistant" || (message?.role === "toolResult" && message.usage !== undefined)) {
      return message.usage?.cost?.total ?? 0;
    } else {
      return 0; // user and custom messages cost nothing
    }
  } else if ((entry.type === "branch_summary" || entry.type === "compaction") && field(entry, "usage") !== undefined) {
    return (field(entry, "usage") as Cost).cost?.total ?? 0;
  } else {
    return 0; // other entries cost nothing
  }
}

/**
 * What a session's entries cost: the answers, the tools' own requests, the summaries of branches and
 * compactions.
 */
export function sessionCost(entries: readonly StoredEntry[]): number {
  return entries.reduce((sum, entry) => sum + entryCost(entry), 0);
}

/** The data of the last custom entry of a type, read through its format (documents/entries.ts). */
export function lastData<T>(entries: readonly StoredEntry[], def: EntryDef): T | undefined {
  return customData<T>(def, entries.findLast((candidate) => isCustom(def, candidate)));
}

/** The custom entries whose last one the state reads. */
const LAST_OF = [ENTRY_TYPES.mode, ENTRY_TYPES.modelRef, ENTRY_TYPES.madness, ENTRY_TYPES.instructions] as const;

/**
 * The version of what a fold tells: a stored view a client keeps (its store's `stored_view`) of
 * another version is folded again, never shown. Raised whenever the fold tells a session otherwise.
 */
export const STORED_FOLD_VERSION = 2;

/**
 * The state and the view a branch's entries tell, taken one entry at a time in the branch's order
 * (what storedState and storedSession are over an array): it keeps only the last entries of each kind
 * it reads, the tasks by their last records, the time of the last entry, and the sum of costs.
 */
export class StoredFold {
  private readonly last = new Map<EntryDef, StoredEntry>();
  private readonly tasks = new Map<string, Task>();
  private model: StoredEntry | undefined;
  private thinking: StoredEntry | undefined;
  private name: StoredEntry | undefined;
  private answer: StoredEntry | undefined;
  /** The last entry of the session's own (a lane's entries are its caller's). */
  private own: StoredEntry | undefined;
  private cost = 0;
  /** The time of the latest entry (its `timestamp`): the last moment the journal tells of. */
  private lastAt: number | undefined;

  add(entry: StoredEntry): void {
    for (const def of LAST_OF) {
      if (isCustom(def, entry)) {
        this.last.set(def, entry);
      } else {
        // another kind
      }
    }
    const data = customData<TaskEntryData>(ENTRY_TYPES.task, entry);
    if (data !== undefined) {
      const { task } = data;
      this.tasks.set(task.id, task);
    } else {
      // not a task's record
    }
    const timestamp = field(entry, "timestamp");
    const at = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
    if (Number.isFinite(at)) {
      this.lastAt = Math.max(this.lastAt ?? at, at);
    } else {
      // an entry without its time
    }
    if (entry.type === "model_change") {
      this.model = entry;
    } else if (entry.type === "thinking_level_change") {
      this.thinking = entry;
    } else if (entry.type === "session_info") {
      this.name = entry;
    } else if (entry.type === "message" && (field(entry, "message") as { role?: string } | undefined)?.role === "assistant") {
      this.answer = entry;
    } else {
      // nothing the view reads
    }
    this.own = field(entry, "lane") === undefined ? entry : this.own;
    this.cost += entryCost(entry);
  }

  private lastData<T>(def: EntryDef): T | undefined {
    return customData<T>(def, this.last.get(def));
  }

  /**
   * The session's HarnessState: madness, the mode of its last run (SIMPLE of an earlier harness read
   * as BUILD; its `harness-variant` entries not read), the reference it follows, its tasks (each by
   * its last record, the newest first). A command recorded as running ended with the agent that ran
   * it: shown stopped by the session, as its agent records it when it starts again, ended at the
   * journal's last entry (never before it started); a subagent goes on (its agent follows it again).
   */
  state(): HarnessState {
    const initial = initialHarnessState();
    const mode = this.lastData<{ mode?: unknown }>(ENTRY_TYPES.mode)?.mode;
    const ref = this.lastData<ModelRefEntry>(ENTRY_TYPES.modelRef);
    return {
      ...initial,
      madness: this.lastData<{ enabled?: unknown }>(ENTRY_TYPES.madness)?.enabled === true,
      instructions: this.lastData<{ name: string }>(ENTRY_TYPES.instructions)?.name ?? initial.instructions,
      mode: readRunMode(mode) ?? "plan",
      ...(ref?.ref !== undefined && ref.resolved !== undefined ? { model: { ref: ref.ref, resolved: ref.resolved } } : {}),
      tasks: [...this.tasks.values()].map((task) => this.ended(task)).sort((a, b) => b.startedAt - a.startedAt || Number(b.id.slice(1)) - Number(a.id.slice(1))),
    };
  }

  /** A task as it is now: a command recorded as running stopped by the session where its journal ends. */
  private ended(task: Task): Task {
    if (task.kind === "command" && !taskEnded(task)) {
      return { ...task, state: "stopped", stoppedBy: "session", endedAt: Math.max(this.lastAt ?? task.startedAt, task.startedAt) };
    } else {
      return task; // ended, or one that goes on without its agent (a timer, a subagent)
    }
  }

  /**
   * The session's view: its model and thinking level (the last changes of them), its name, what it
   * cost and the context its last answer took; its leaf, the branch's last own entry; idle, nothing
   * queued. How full the context is needs the model's window, which only the agent knows: not said.
   */
  session(session: { sessionId: string; cwd: string; sessionFile?: string }): SessionView {
    const tokens = (field(this.answer, "message") as { usage?: { totalTokens?: number } } | undefined)?.usage?.totalTokens;
    const named = field(this.name, "name");
    const sessionName = typeof named === "string" && named.trim() !== "" ? named.trim() : undefined;
    const level = field(this.thinking, "thinkingLevel");
    const leaf = field(this.own, "id");
    return {
      sessionId: session.sessionId,
      ...(session.sessionFile !== undefined ? { sessionFile: session.sessionFile } : {}),
      ...(sessionName !== undefined ? { sessionName } : {}),
      cwd: session.cwd,
      leaf: typeof leaf === "string" ? leaf : null,
      ...(this.model !== undefined ? { model: { provider: String(field(this.model, "provider")), id: String(field(this.model, "modelId")) } } : {}),
      thinkingLevel: typeof level === "string" ? level : "off",
      activity: "idle",
      queue: { steering: [] },
      usage: { costUsd: this.cost, ...(tokens !== undefined ? { contextTokens: tokens } : {}) },
    };
  }
}

/** A fold of these entries. */
function foldOf(entries: readonly StoredEntry[]): StoredFold {
  const fold = new StoredFold();
  for (const entry of entries) {
    fold.add(entry);
  }
  return fold;
}

/** The session's HarnessState from its entries (StoredFold.state). */
export function storedState(entries: readonly StoredEntry[]): HarnessState {
  return foldOf(entries).state();
}

/** The session's view from its entries (StoredFold.session). */
export function storedSession(entries: readonly StoredEntry[], session: { sessionId: string; cwd: string; sessionFile?: string }): SessionView {
  return foldOf(entries).session(session);
}
