// The sessions of this agent's hub as its model reads them: the hub's list of stored sessions with
// the agents serving them (a new session's agent before its file is written among them), and any
// session's journal read by entry numbers (journal_read: in pages, its generation kept), its tasks
// and events the journal's records — so a session reads alike live or stored, its own or another's.

import { ENTRY_TYPES, customData } from "#protocol/documents/entries.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import type { AgentInfo, JournalLine, SessionListItem } from "#protocol/hub.ts";
import type { HarnessEvent, Task } from "#protocol/tasks.ts";
import type { HubRequests } from "../host.ts";
import { findSession } from "./refs.ts";

/** A session of the hub: its stored list item (none while its agent has written nothing), the agent serving it. */
export type HubSession = {
  id: string;
  cwd: string;
  name?: string;
  /** Its last message's time, else its start's (ms). */
  modified: number;
  /** Its journal; none before its agent wrote it. */
  path?: string;
  /** Entries in its journal (the header not counted). */
  count: number;
  firstMessage?: string;
  /** The session of the agent that started it, when it is a subagent's. */
  parent?: string;
  /** The agent serving it now. */
  agent?: AgentInfo;
};

/** Whether the session's agent works now: a run, or a question to the operator open. */
export function running(session: HubSession): boolean {
  return session.agent?.summary.status === "running" || session.agent?.summary.status === "waiting";
}

/** The journal's records of tasks (the last of each counts, in their first record's order) and of events. */
export type JournalWork = { tasks: Task[]; events: HarnessEvent[] };

export class HubSessions {
  private readonly hub: HubRequests;

  constructor(hub: HubRequests) {
    this.hub = hub;
  }

  /** Every session of the hub, the newest first: the stored ones and the agents' new ones not written yet. */
  async list(): Promise<HubSession[]> {
    const [{ sessions }, { agents }] = await Promise.all([this.hub.request("sessions_list", {}), this.hub.request("agents_list", {})]);
    const bySession = new Map(agents.map((agent) => [agent.sessionId, agent]));
    const byFile = new Map(sessions.map((session) => [session.path, session.id]));
    const stored = sessions.map((session): HubSession => this.stored(session, bySession.get(session.id), byFile));
    const unwritten = agents
      .filter((agent) => !sessions.some((session) => session.id === agent.sessionId))
      .map((agent): HubSession => ({ id: agent.sessionId, cwd: agent.cwd, ...(agent.name !== undefined ? { name: agent.name } : {}), modified: agent.startedAt, count: 0, agent }));
    return [...stored, ...unwritten].sort((a, b) => b.modified - a.modified);
  }

  private stored(session: SessionListItem, agent: AgentInfo | undefined, byFile: Map<string, string>): HubSession {
    const parent = session.parentSession !== undefined ? byFile.get(session.parentSession) : undefined;
    return {
      id: session.id,
      cwd: session.cwd,
      ...(session.name !== undefined ? { name: session.name } : {}),
      modified: Number.isNaN(session.modified) ? session.mtime : session.modified,
      path: session.path,
      count: session.count,
      ...(session.firstMessage !== undefined ? { firstMessage: session.firstMessage } : {}),
      ...(parent !== undefined ? { parent } : {}),
      ...(agent !== undefined ? { agent } : {}),
    };
  }

  /** The session a reference names: a session's id or its prefix, or (`subagentSession`) the session of one of this session's subagents' tasks. */
  async find(ref: string, subagentSession: (taskId: string) => string | undefined): Promise<HubSession> {
    const sessions = await this.list();
    const ofTask = subagentSession(ref);
    return findSession(ofTask ?? ref, sessions);
  }

  /**
   * The journal's entries `from` to `to` (`to` exclusive), in pages; the journal of another
   * generation (pi rewrote it) is read again from its new one, once.
   */
  async entries(session: HubSession, from: number, to: number): Promise<{ count: number; entries: JournalLine[] }> {
    const path = session.path;
    if (path === undefined) {
      return { count: 0, entries: [] }; // its agent has written nothing yet
    } else {
      try {
        return await this.pages(path, from, to);
      } catch (error) {
        if ((error as { code?: unknown }).code === "generation_changed") {
          return this.pages(path, from, to);
        } else {
          throw error;
        }
      }
    }
  }

  private async pages(path: string, from: number, to: number): Promise<{ count: number; entries: JournalLine[] }> {
    const entries: JournalLine[] = [];
    let generation = "";
    let count = 0;
    let next = Math.max(1, from);
    let more = true;
    while (more) {
      const page = await this.hub.request("journal_read", { file: path, generation, from: next, to });
      generation = page.generation;
      count = page.count;
      entries.push(...page.entries);
      const last = page.entries.at(-1)?.n;
      // a page ends at its limits: the next one from after its last entry, until `to` or the journal's end
      next = last !== undefined ? last + 1 : Math.min(to, count + 1);
      more = page.entries.length > 0 && next < Math.min(to, count + 1);
    }
    return { count, entries };
  }

  /** The tasks and events a session's journal records: its last record of each task. */
  async work(session: HubSession): Promise<JournalWork> {
    const { entries } = await this.entries(session, 1, Number.MAX_SAFE_INTEGER);
    const tasks = new Map<string, Task>();
    const events: HarnessEvent[] = [];
    for (const line of entries) {
      const entry = parse(line.line);
      const task = customData<TaskEntryData>(ENTRY_TYPES.task, entry)?.task;
      const event = task === undefined ? customData<HarnessEvent>(ENTRY_TYPES.event, entry) : undefined;
      if (task !== undefined) {
        tasks.set(task.id, task);
      } else if (event !== undefined) {
        events.push(event);
      } else {
        // another entry
      }
    }
    return { tasks: [...tasks.values()], events };
  }
}

function parse(line: string): { type: string } | undefined {
  try {
    const value = JSON.parse(line) as unknown;
    return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string" ? (value as { type: string }) : undefined;
  } catch {
    return undefined; // malformed: no entry
  }
}
