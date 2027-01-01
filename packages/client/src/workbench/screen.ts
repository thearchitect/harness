// The screen as a pure function of what a window holds: every reading of the workbench — its tabs,
// what is shown, the rows of the strip, the zones — and the whole Screen a UI draws. What it is given
// (WindowData) is data to read alone: no request, no notice, no way to tell a change, so drawing can
// write nothing by construction. What the model does because of what it holds — an agent followed, a
// link taken, a task's output read — is the workbench's reaction to its changes (Workbench.react),
// which asks here what it is due (wantedAgents, shownTask, goesByTime, searchStart).

import type { AgentInfo, AgentSummary, BundleNews, HubStatus, WorkspaceData } from "#protocol/hub.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import type { HarnessState, RunMode } from "#protocol/state.ts";
import { isBackground, taskEnded, taskLabel, type SubagentTask, type Task } from "#protocol/tasks.ts";
import { firstBlockEnd } from "#protocol/workspace-changes.ts";
import type { Keymap } from "../input/policy.ts";
import type { AgentModel, Matches, TranscriptItem } from "../model/agent-model.ts";
import { agentKey, hubUnavailable, type HubAgent, type HubState } from "../model/client-model.ts";
import type { TerminalModel } from "../model/terminal-model.ts";
import type { CallbackRelay } from "./callback-relays.ts";
import type { HubDialog } from "./hub-dialog.ts";
import type { KeysDialog } from "./keys-dialog.ts";
import type { NewSession } from "./new-session.ts";
import { emptyOutput, type TaskOutput } from "./output-window.ts";
import { startingMatch } from "./search.ts";
import { matcherOf } from "../model/item-text.ts";
import { taskHeading, timerClock } from "./task-view.ts";
import { proxyProblem } from "./hub-section.ts";
import { updateStatusLine } from "./update-section.ts";
import { DEFAULT_VIEW, type ScrollAnchor, type TabView } from "./view-state.ts";
import type { EditorZone, Glyph, HubRow, Item, KeyHint, MainZone, OverlayKind, Picker, Screen, SearchRead, SearchView, SearchZone, SessionRow, ShownImage, StatusLine, Tab, TabKey, TabRecord } from "./workbench.ts";

/** Screen widths (columns; the app converts them to `ch`) below which a strip hides behind an overlay. */
export const LEFT_STRIP_MIN = 72;
/** How long a notice stays in the status line. */
export const NOTICE_MS = 15_000;

/** The keys of choosing a new session's folder, in the editor's place. */
export const NEW_SESSION_HINTS: KeyHint[] = [
  { key: "↑↓", does: "select" },
  { key: "→", does: "open" },
  { key: "←", does: "up" },
  { key: "type", does: "filter" },
  { key: "enter", does: "create here" },
  { key: "esc", does: "cancel" },
];

/**
 * What a window shows: a session, or the choice of a new session's folder (with the session it goes
 * back to). One value: the screen and every action follow the same thing, never a session out of sight.
 */
export type Shown = { kind: "session"; key: TabKey } | { kind: "choice"; choice: NewSession; back?: TabKey };

/**
 * The open search: its session (the one shown: a tab's own or a subagent's), query, the block of its current match (undefined: none yet), where the
 * view was when it opened (Esc returns there) and its place on the branch (undefined: the end it
 * followed), whether the last step went round, and a count of the current match's changes (the UI
 * centers its line on each).
 */
export type SearchState = {
  readonly session: TabKey;
  readonly query: string;
  readonly current: string | undefined;
  readonly origin: ScrollAnchor;
  readonly originAt: number | undefined;
  readonly wrapped: boolean;
  readonly center: number;
};

/** The client as the screen reads it: what it holds, without its connections (their names alone). */
export interface ClientData {
  readonly home: string | undefined;
  readonly connections: ReadonlyMap<string, unknown>;
  readonly hubs: ReadonlyMap<string, HubState>;
  readonly agents: ReadonlyMap<string, HubAgent>;
  readonly full: ReadonlyMap<string, AgentModel>;
  readonly workspaces: ReadonlyMap<string, WorkspaceData>;
  /** Whether an agent is followed in full, its snapshot here. */
  followed(hub: string, agentId: string): boolean;
  hubStatus(hub: string): Readonly<HubStatus> | undefined;
  storedModel(hub: string, file: string | undefined): AgentModel | undefined;
  listedName(hub: string, file: string | undefined): string | undefined;
  /** A session of a hub's list by its id: its journal and folder (a subagent's, whose agent is gone). */
  listedSession(hub: string, sessionId: string): { path: string; cwd: string } | undefined;
  /** Why a session's last agent crashed, while no agent serves it. */
  crashOf(hub: string, sessionId: string): string | undefined;
  account(hub: string): string | undefined;
}

/** Everything a window holds, at one moment, to be read. */
export type WindowData = {
  readonly client: ClientData;
  readonly now: number;
  readonly keymap: Keymap;
  /** Whether the window holds its home hub in its process. */
  readonly holdsHome: boolean;
  readonly shown: Shown | undefined;
  /** The hub the window was left on, until it shows something. */
  readonly restoredHub: string | undefined;
  /** The window's own sessions, not among their hubs' tabs yet. */
  readonly own: readonly TabRecord[];
  /** The separator whose name the operator is typing (a click opened its field): its hub and id. */
  readonly naming: { readonly hub: string; readonly id: string } | undefined;
  /** What each tab left, by `hub/sessionId`. */
  readonly views: ReadonlyMap<string, TabView>;
  /** The tabs whose agent is starting, by `hub/sessionId`. */
  readonly starting: ReadonlySet<string>;
  /** The last task end the operator has looked at, by session. */
  readonly tasksSeen: ReadonlyMap<string, number>;
  /** The window of the task's output shown (output-window.ts): its lines held, its key the task's taskKey. */
  readonly output: TaskOutput | undefined;
  readonly notice: { readonly level: "info" | "warning" | "error"; readonly message: string; readonly at: number } | undefined;
  /** What is new for the window's own bundle. */
  readonly news: BundleNews | undefined;
  readonly picker: Picker | undefined;
  readonly hubDialog: HubDialog | undefined;
  readonly keysDialog: KeysDialog | undefined;
  readonly overlays: readonly OverlayKind[];
  readonly image: ShownImage | undefined;
  readonly search: SearchState | undefined;
  readonly prefill: Screen["prefill"];
  readonly link: Screen["openUrl"];
  readonly relays: readonly CallbackRelay[];
  readonly terminal: TerminalModel | undefined;
  /** The terminal of the task in a terminal shown (its taskKey), and whether the operator took it over. */
  readonly tty: { readonly key: string; readonly terminal: TerminalModel; readonly captured: boolean } | undefined;
  readonly reveal: Screen["reveal"];
  readonly restored: number;
};

/* ----- names ----- */

/** Whether a record is a tab's: the same session on the same hub. */
export function sameTab(record: TabKey, tab: TabKey): boolean {
  return record.hub === tab.hub && record.sessionId === tab.sessionId;
}

/** A task's output is kept by its session and number: tasks of other sessions have the same numbers. */
export function taskKey(tab: TabKey, taskId: string): string {
  return `${tab.hub}/${tab.sessionId}/${taskId}`;
}

/** The item a scroll anchor is at; undefined while it follows the end. */
export function anchorKey(anchor: ScrollAnchor): string | undefined {
  return anchor === "follow" ? undefined : anchor.key;
}

function viewOf(w: Pick<WindowData, "views">, tab: TabKey): TabView {
  return w.views.get(`${tab.hub}/${tab.sessionId}`) ?? DEFAULT_VIEW;
}

/* ----- tabs ----- */

/**
 * A hub's sessions as the window places them: its workspace's entries — tabs and the separators
 * between their blocks — with the window's own sessions (`own`: not among the hub's yet) at the end
 * of the first block, where a new session is.
 */
export type Placed = { kind: "tab"; record: TabRecord; own: boolean } | { kind: "separator"; id: string; name?: string };

export function placedOf(client: Pick<ClientData, "workspaces">, hub: string, own: readonly TabRecord[]): Placed[] {
  const entries = client.workspaces.get(hub)?.entries ?? [];
  const shared = entries.map((entry): Placed => {
    if (entry.kind === "separator") {
      return { kind: "separator", id: entry.id, ...(entry.name !== undefined ? { name: entry.name } : {}) };
    } else {
      const record: TabRecord = { hub, sessionId: entry.sessionId, sessionFile: entry.sessionFile, cwd: entry.cwd, ...(entry.seen !== undefined ? { seen: entry.seen } : {}) };
      return { kind: "tab", record, own: false };
    }
  });
  const mine = own
    .filter((record) => record.hub === hub && !entries.some((entry) => entry.kind === "session" && entry.sessionId === record.sessionId))
    .map((record): Placed => ({ kind: "tab", record, own: true }));
  const end = firstBlockEnd(entries);
  return [...shared.slice(0, end), ...mine, ...shared.slice(end)];
}

/** The hubs of the window's tabs in order: those the client knows, the home hub's first; then those only the window's own sessions name. */
function tabHubs(client: Pick<ClientData, "workspaces" | "home">, own: readonly TabRecord[]): string[] {
  const known = [...client.workspaces.keys()].sort((a, b) => (a === client.home ? -1 : b === client.home ? 1 : 0));
  const more = own.map((record) => record.hub).filter((hub, index, all) => !known.includes(hub) && all.indexOf(hub) === index);
  return [...known, ...more];
}

export function glyphOf(summary: AgentSummary | undefined, seen: number | undefined, unavailable: string | undefined): Glyph {
  if (unavailable !== undefined) {
    return "⊘";
  } else if (summary === undefined) {
    return " ";
  } else if (summary.waiting > 0) {
    return "◆";
  } else if (summary.lastOutcome === "error" && (seen ?? 0) < summary.lastActivity) {
    return "✗";
  } else if (summary.status === "running") {
    return "●";
  } else if (summary.lastOutcome === "ok" && (seen ?? 0) < summary.lastActivity) {
    return "✓";
  } else {
    return " ";
  }
}

/** The agents of a session's subagents on its hub. */
export function descendantsOf(client: Pick<ClientData, "agents">, hub: string, agentId: string): HubAgent[] {
  return [...client.agents.values()].filter((candidate) => candidate.hub === hub && candidate.parent === agentId);
}

/**
 * A tab's title: its agent's title or name; else the session's name as read from its file, or as its
 * hub's list has it (known right after connecting, before any session is read); else its folder.
 */
function tabTitle(client: ClientData, record: TabRecord, agent: AgentInfo | undefined): string {
  const file = record.sessionFile;
  const stored = client.storedModel(record.hub, file)?.session?.sessionName;
  const title = agent?.summary.title !== undefined && agent.summary.title !== "" ? agent.summary.title : undefined;
  return title ?? agent?.name ?? stored ?? client.listedName(record.hub, file) ?? record.cwd.split("/").pop() ?? record.sessionId.slice(0, 8);
}

/** The window's tabs, hub by hub in the strip's order: each hub's, its own sessions at the end of its first block. */
export function tabsOf(client: ClientData, own: readonly TabRecord[]): Tab[] {
  const placed = tabHubs(client, own).flatMap((hub) => placedOf(client, hub, own).flatMap((entry) => (entry.kind === "tab" ? [entry] : [])));
  return placed.map(({ record, own: mine }, index) => {
    const agent = [...client.agents.values()].find((candidate) => candidate.hub === record.hub && candidate.sessionId === record.sessionId);
    const unavailable = client.connections.has(record.hub) ? undefined : hubUnavailable(record.hub, client.hubs.get(record.hub));
    // a subagent that waits for the operator makes its session wait too
    const childWaits = agent !== undefined && unavailable === undefined && descendantsOf(client, record.hub, agent.id).some((child) => child.summary.waiting > 0);
    return {
      ...record,
      agent,
      glyph: childWaits ? "◆" : glyphOf(agent?.summary, record.seen, unavailable),
      title: tabTitle(client, record, agent),
      // a followed agent's mode as its model has it (its `agent` row's, of the same stream; its snapshot
      // here); else its summary's
      mode: (agent !== undefined && client.followed(record.hub, agent.id) ? client.full.get(agentKey(record.hub, agent.id))?.state.mode : undefined) ?? agent?.summary.mode ?? "plan",
      unavailable,
      index,
      draft: mine,
    };
  });
}

/**
 * The strip's rows of a hub's sessions: its tabs (of `tabs`, the window's), the separators between
 * their blocks, and `+ new` at the end of the first block (before the first separator), where a new
 * session goes; with no hub, `+ new` alone.
 */
export function sessionRowsOf(client: Pick<ClientData, "workspaces">, own: readonly TabRecord[], tabs: readonly Tab[], hub: string | undefined): SessionRow[] {
  const rows =
    hub === undefined
      ? []
      : placedOf(client, hub, own).flatMap((entry): SessionRow[] => {
          if (entry.kind === "separator") {
            return [entry];
          } else {
            const tab = tabs.find((candidate) => sameTab(candidate, entry.record));
            return tab !== undefined ? [{ kind: "tab", tab }] : [];
          }
        });
  const first = rows.findIndex((row) => row.kind === "separator");
  const end = first === -1 ? rows.length : first;
  return [...rows.slice(0, end), { kind: "new" }, ...rows.slice(end)];
}

/**
 * The session after (`forward`) or before `from` in the strip's rows, round: from a folder's choice
 * (no session shown), the one after or before `+ new`; `+ new` itself is never one. None: no session.
 */
export function cycledTab(rows: readonly SessionRow[], from: Tab | undefined, forward: boolean): Tab | undefined {
  const tabAt = from !== undefined ? rows.findIndex((row) => row.kind === "tab" && sameTab(row.tab, from)) : -1;
  const at = tabAt !== -1 ? tabAt : rows.findIndex((row) => row.kind === "new");
  const tabs = rows.flatMap((row, index) => (row.kind === "tab" ? [{ tab: row.tab, index }] : []));
  const next = forward ? (tabs.find((entry) => entry.index > at) ?? tabs[0]) : (tabs.findLast((entry) => entry.index < at) ?? tabs.at(-1));
  return next?.tab;
}

/** The tab of the session shown; undefined while a folder's choice is, or nothing yet. */
export function activeTabOf(shown: Shown | undefined, tabs: readonly Tab[]): Tab | undefined {
  return shown?.kind === "session" ? tabs.find((tab) => sameTab(tab, shown.key)) : undefined;
}

/** The hub of what the window shows: the session's, or the choice's. */
export function shownHubOf(shown: Shown | undefined): string | undefined {
  if (shown === undefined) {
    return undefined;
  } else if (shown.kind === "session") {
    return shown.key.hub;
  } else {
    return shown.choice.hub;
  }
}

/**
 * The hub the strip shows: that of what the window shows; before it shows anything, the hub it was
 * left on, else the home hub when it is connected, else the first hub reached.
 */
export function hubOf(client: ClientData, shown: Shown | undefined, restoredHub: string | undefined): string | undefined {
  const home = client.home;
  return shownHubOf(shown) ?? restoredHub ?? (home !== undefined && client.connections.has(home) ? home : [...client.connections.keys()][0]);
}

/** The hubs block: this client's own hub first, then the others it reaches; one glyph each. */
export function hubRowsOf(client: ClientData, holdsHome: boolean): HubRow[] {
  const home = client.home;
  const names = [...new Set([...(home !== undefined ? [home] : []), ...client.connections.keys(), ...client.hubs.keys()])];
  return names.map((name) => {
    const agents = [...client.agents.values()].filter((agent) => agent.hub === name);
    const state = client.hubs.get(name)?.state;
    const glyph =
      state === "connecting"
        ? "◌"
        : state === "offline" || !client.connections.has(name)
          ? "⊘"
          : agents.some((agent) => agent.summary.waiting > 0 || agent.summary.status === "waiting")
            ? "◆"
            : agents.some((agent) => agent.summary.status === "running")
              ? "●"
              : "";
    return { name, label: name === home && holdsHome ? "inprocess" : name, glyph };
  });
}

/** A tab's session as the window has it: its agent's, or (its agent not up yet) as read from its file. */
export function modelOf(client: ClientData, tab: Tab | undefined): AgentModel | undefined {
  if (tab === undefined) {
    return undefined;
  } else if (tab.agent !== undefined) {
    return client.full.get(agentKey(tab.hub, tab.agent.id));
  } else {
    return client.storedModel(tab.hub, tab.sessionFile);
  }
}

/**
 * The session a window shows and the tab that frames it (its row in the lane, its tasks block, the
 * field's draft, its terminal): the tab's own session, or a subagent opened from the tab's tasks
 * block — a session like any other, shown by the same path, the tab only framing it. `key`: the
 * session's own (its view, its search); `agent`: its agent here; `model`: its model as the window
 * has it (its agent's followed, else as read from its file); `subagent`: the item and task it was
 * opened from.
 */
export type ShownSession = {
  readonly tab: Tab;
  readonly key: TabKey;
  readonly agent: HubAgent | undefined;
  readonly model: AgentModel | undefined;
  readonly subagent: { readonly item: string; readonly task: SubagentTask } | undefined;
};

/** The session shown (shownSessionOf's): the tab's own, or the subagent chosen in its tasks block. */
export function shownSessionOf(w: Pick<WindowData, "client" | "shown" | "views">, tabs: readonly Tab[]): ShownSession | undefined {
  const tab = activeTabOf(w.shown, tabs);
  if (tab === undefined) {
    return undefined; // a folder's choice, or nothing yet
  } else {
    const own = modelOf(w.client, tab);
    const selected = viewOf(w, tab).selected;
    const task = selected !== "session" && own !== undefined ? taskOf(selected, own.state.tasks) : undefined;
    if (task?.kind === "subagent") {
      const agentId = task.facts.agentId;
      const agent = agentId !== undefined ? w.client.agents.get(agentKey(tab.hub, agentId)) : undefined;
      const followed = agentId !== undefined ? w.client.full.get(agentKey(tab.hub, agentId)) : undefined;
      // its agent gone: its session as read from its file, as a tab's without its agent
      const file = agent?.sessionFile ?? w.client.listedSession(tab.hub, task.facts.session)?.path;
      const model = followed ?? (agent === undefined ? w.client.storedModel(tab.hub, file) : undefined);
      return { tab, key: { hub: tab.hub, sessionId: task.facts.session }, agent, model, subagent: { item: selected, task } };
    } else {
      return { tab, key: { hub: tab.hub, sessionId: tab.sessionId }, agent: tab.agent, model: own, subagent: undefined };
    }
  }
}

/** The line above a subagent's transcript: its name and task, its state, how it is steered. */
export function subagentHeading(task: SubagentTask, item: string): string {
  return [`${taskLabel(task)} · ${item}`, task.state, "the editor steers it while it runs"].join(" · ");
}

/**
 * The mode the field shows: the run's while the session shown runs; a subagent's own otherwise (what
 * is sent to it goes in its task's mode, whatever the text asks); else what the text asks for.
 */
export function editorModeOf(session: ShownSession | undefined, asked: RunMode): RunMode {
  const model = session?.model;
  if (model?.running === true) {
    return model.state.mode;
  } else if (session?.subagent !== undefined) {
    return session.subagent.task.facts.mode;
  } else {
    return asked;
  }
}

/* ----- the session's items ----- */

/**
 * A task's glyph, of any kind: running (a background process, or a timer waiting: living, holding no
 * work, nothing turning), waiting for the operator, and an end not seen yet (a stop on purpose has none).
 */
export function taskGlyph(task: Task, seen: number | undefined): Glyph {
  switch (task.state) {
    case "running":
      return isBackground(task) || task.kind === "timer" ? "≈" : "●";
    case "waiting":
      return "◆";
    case "done":
      return (seen ?? 0) >= (task.endedAt ?? 0) ? " " : "✓";
    case "failed":
      return (seen ?? 0) >= (task.endedAt ?? 0) ? " " : "✗";
    case "stopped":
      return " ";
    default:
      throw new Error(`unknown task state: ${String(task.state satisfies never)}`);
  }
}

/**
 * Tasks as the strip lists them: what lives long first — live subagents, then live background
 * processes — then the rest; the newest first within each.
 */
export function stripOrder(tasks: readonly Task[]): Task[] {
  const subagents = tasks.filter((task) => task.kind === "subagent" && !taskEnded(task));
  const background = tasks.filter((task) => isBackground(task) && !taskEnded(task));
  const rest = tasks.filter((task) => !subagents.includes(task) && !background.includes(task));
  return [...newestFirst(subagents), ...newestFirst(background), ...newestFirst(rest)];
}

/** Tasks or subagents, the newest first (of two started in the same millisecond, the one listed later). */
function newestFirst<T extends { startedAt: number }>(rows: readonly T[]): T[] {
  return [...rows].reverse().sort((a, b) => b.startedAt - a.startedAt);
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`;
}

/** The items of a session: itself first, then its tasks of both kinds in one list (stripOrder). */
export function itemsOf(tab: Tab, state: HarnessState | undefined, seen: number | undefined, now: number): Item[] {
  // the strip's sessions block above names the session: its row is its own agent, `agent`, in the color
  // of its current or last run's mode
  const session: Item = { kind: "session", id: "session", label: "agent", detail: tab.mode.toUpperCase(), glyph: tab.glyph, mode: state?.mode ?? tab.mode };
  // live subagents and background processes right under `agent`, then the rest; while one runs,
  // how long; after, a command's exit code (its glyph says the rest, a subagent's alone)
  const row = (task: Task, id: string, indent: string): Item => ({
    kind: task.kind === "subagent" ? "subagent" : "task",
    id,
    // a timer: the time it ends, then its message
    label: `${indent}${task.kind === "timer" ? `⏲ ${timerClock(task.facts.at, now)} ${taskLabel(task)}` : taskLabel(task)}`,
    // (a timer's time is in its label: nothing ticks for it)
    detail: task.kind === "timer" ? "" : task.endedAt === undefined ? duration(now - task.startedAt) : task.kind === "command" && task.facts.exitCode !== undefined ? String(task.facts.exitCode) : "",
    glyph: taskGlyph(task, seen),
    // a subagent is a session: its text in the color of its own mode, as a session's (the last one
    // once it ended); a command is no session: the text's color (the mode its end is handled in is
    // on its own screen)
    ...(task.kind === "subagent" ? { mode: task.facts.mode } : {}),
  });
  // a subagent's own tasks right under it, indented, in the same order (`t7/t1`: its t1)
  const tasks: Item[] = stripOrder(state?.tasks ?? []).flatMap((task) => [
    row(task, task.id, ""),
    ...(task.kind === "subagent" ? stripOrder(task.facts.tasks ?? []).map((own) => row(own, `${task.id}/${own.id}`, "  ")) : []),
  ]);
  return [session, ...tasks];
}

/**
 * The agent a task of the session's strip is its own task of, and its id there: the session's
 * (`t3`), or its subagent's (`t7/t1`: the subagent's t1, through its agent); undefined when gone.
 */
export function taskOwner(id: string, agentId: string, tasks: readonly Task[]): { agentId: string; taskId: string } | undefined {
  const [own, of] = id.split("/");
  if (of === undefined) {
    return { agentId, taskId: id };
  } else {
    const parent = tasks.find((task) => task.id === own);
    const child = parent?.kind === "subagent" ? parent.facts.agentId : undefined;
    return child !== undefined ? { agentId: child, taskId: of } : undefined;
  }
}

/** The session whose store holds a task's output, and its id there: the session's own (`t3`), or its subagent's (`t7/t1`: the subagent's session). */
function outputOwner(id: string, sessionId: string, tasks: readonly Task[]): { session: string; ref: string } | undefined {
  const [own, of] = id.split("/");
  if (of === undefined) {
    return { session: sessionId, ref: id };
  } else {
    const parent = tasks.find((task) => task.id === own);
    return parent?.kind === "subagent" ? { session: parent.facts.session, ref: of } : undefined;
  }
}

/** How `harness output` names a task's output: its session's id and its id there. */
function outputRef(selected: string, tasks: readonly Task[], sessionId: string): string | undefined {
  const owner = outputOwner(selected, sessionId, tasks);
  return owner !== undefined ? `${owner.session}/${owner.ref}` : undefined;
}

/** The task an item of the strip names: the session's (`t3`), or a subagent's own (`t7/t1`). */
function taskOf(selected: string, tasks: readonly Task[]): Task | undefined {
  const [own, of] = selected.split("/");
  const task = tasks.find((candidate) => candidate.id === own);
  if (of === undefined) {
    return task;
  } else {
    return task?.kind === "subagent" ? task.facts.tasks?.find((candidate) => candidate.id === of) : undefined;
  }
}

/* ----- the main area ----- */

/**
 * What the main area shows: a session's transcript (a subagent's under its heading), a command's or
 * a timer's view chosen in the tab's tasks block, or a folder's choice.
 */
function mainZoneOf(w: WindowData, session: ShownSession | undefined): MainZone {
  const tab = session?.tab;
  const selected = tab !== undefined ? viewOf(w, tab).selected : "session";
  const tasks = modelOf(w.client, tab)?.state.tasks;
  if (w.shown?.kind === "choice") {
    return { kind: "newSession", choice: w.shown.choice };
  } else if (session?.subagent !== undefined) {
    return { kind: "transcript", heading: subagentHeading(session.subagent.task, session.subagent.item) };
  } else if (selected === "session" || tasks === undefined || tab === undefined) {
    return { kind: "transcript", heading: undefined };
  } else {
    const task = taskOf(selected, tasks);
    // a subagent's is its session (above); a task gone keeps its view, without its heading
    const command = task?.kind === "subagent" ? undefined : task;
    // a task in a terminal: its terminal, once the window follows it
    const tty = w.tty !== undefined && w.tty.key === taskKey(tab, selected) ? w.tty : undefined;
    return {
      kind: "task",
      taskId: selected,
      task: command,
      heading: command !== undefined ? taskHeading(command, w.now, w.keymap.hint("terminal.toggle"), outputRef(selected, tasks, tab.sessionId)) : undefined,
      // its lines as the window holds them; a command not read yet is loading, a timer has none
      output: w.output !== undefined && w.output.key === taskKey(tab, selected) ? w.output : emptyOutput(taskKey(tab, selected), command?.kind === "command" && command.facts.tty === undefined),
      terminal: tty?.terminal,
      captured: tty?.captured === true,
    };
  }
}

/** The interaction the session shown waits on: its own first, then its subagents'. */
function askingOf(w: WindowData, session: ShownSession | undefined): { request: InteractionRequest; from?: string } | undefined {
  const own = session?.model?.interactions[0];
  const agent = session?.agent;
  if (session === undefined || agent === undefined) {
    return undefined;
  } else if (own !== undefined) {
    return { request: own };
  } else {
    for (const child of descendantsOf(w.client, session.key.hub, agent.id)) {
      const request = w.client.full.get(agentKey(session.key.hub, child.id))?.interactions[0];
      if (request !== undefined) {
        return { request, from: child.subagent !== undefined ? `@${child.subagent.name}` : "subagent" };
      } else {
        // this one does not ask
      }
    }
    return undefined;
  }
}

/* ----- the lines over the field ----- */

function statusLinesOf(w: WindowData, tabs: readonly Tab[], session: ShownSession | undefined): StatusLine[] {
  const tab = session?.tab;
  const agent = session?.model;
  const crashed = session !== undefined ? w.client.crashOf(session.key.hub, session.key.sessionId) : undefined;
  const lines: StatusLine[] = [];
  const notice = [w.notice, ...(agent?.notices.slice(-1) ?? [])].filter((candidate) => candidate !== undefined && w.now - candidate.at < NOTICE_MS).sort((a, b) => (b?.at ?? 0) - (a?.at ?? 0))[0];
  if (notice !== undefined) {
    // whole: a notice of several lines (an extension's list of servers) is each of its lines, in order
    for (const text of notice.message.split("\n").filter((line) => line.trim() !== "")) {
      lines.push({ level: notice.level, text });
    }
  } else {
    // no recent notice
  }
  if (tab?.unavailable !== undefined) {
    lines.push({ level: "warning", text: `⊘ ${tab.unavailable}` });
  } else if (tab !== undefined && session?.subagent === undefined && tab.agent === undefined && w.starting.has(`${tab.hub}/${tab.sessionId}`)) {
    lines.push({ level: "info", text: "starting..." }); // shown from its file meanwhile
  } else if (session !== undefined && session.agent === undefined && crashed !== undefined) {
    // it waits for the operator: a tab's own session starts at their input, a subagent by its parent alone (task_start)
    lines.push({ level: "warning", text: session.subagent === undefined ? `⚠ its agent crashed: ${crashed} — type to start it again` : `⚠ its agent crashed: ${crashed}` });
  } else {
    // available, its agent up
  }
  const waiting = tabs.filter((candidate) => candidate !== tab && candidate.glyph === "◆").length;
  if (waiting > 0) {
    lines.push({ level: "warning", text: `◆ ${waiting} other session${waiting > 1 ? "s" : ""} waiting for you` });
  } else {
    // nobody else waits
  }
  return [...lines, ...proxyLinesOf(w, tab?.hub ?? hubOf(w.client, w.shown, w.restoredHub)), ...updateLinesOf(w)];
}

/** The providers' proxy of the hub shown failing: told until a connection goes through again. */
function proxyLinesOf(w: WindowData, hub: string | undefined): StatusLine[] {
  const status = hub !== undefined && w.client.hubs.get(hub)?.state === "online" ? w.client.hubStatus(hub) : undefined;
  const problem = status !== undefined ? proxyProblem(status.providerProxy) : undefined;
  return hub !== undefined && problem !== undefined ? [{ level: "error", text: `✗ hub ${hub}: providers proxy: ${problem} · /panel proxy`, panel: { id: "proxy", hub } }] : [];
}

/**
 * What is new for the window's bundle and for each hub's: told over the field as long as it is so
 * (no dismissing it: a restart or an update ends it). Another bundle installed first: the running
 * process is the old one until it starts again.
 */
function updateLinesOf(w: WindowData): StatusLine[] {
  const told = (news: BundleNews | undefined, whose: string, restart: string): StatusLine[] =>
    news === undefined
      ? []
      : news.installed
        ? [{ level: "warning", text: `${whose} runs an older harness than the one installed: ${restart}` }]
        : news.commits > 0
          ? [{ level: "info", text: `${whose}: ${news.commits} new commit${news.commits === 1 ? "" : "s"} of harness — /panel update` }]
          : [];
  // a hub not online: what it said last is not its news now; an update underway says how it goes instead
  const hubs = [...w.client.hubs].flatMap(([hub, { state }]): StatusLine[] => {
    const status = w.client.hubStatus(hub);
    const underway = status !== undefined ? updateStatusLine(hub, status) : undefined;
    const lines = state !== "online" || status === undefined ? [] : underway !== undefined ? [underway] : told(status.update, `hub ${hub}`, "/panel restart");
    // a click goes where the line says
    return lines.map((line) => ({ ...line, panel: { id: status?.update?.installed === true && underway === undefined ? "restart" : "update", hub } }));
  });
  return [...told(w.news, "this window", "start it again"), ...hubs];
}

/** The run going on, by the mode it runs in. */
export function runningLabel(mode: RunMode): string {
  switch (mode) {
    case "plan":
      return "PLANNING";
    case "build":
      return "BUILDING";
    default:
      throw new Error(`unknown mode: ${String(mode satisfies never)}`);
  }
}

/** What changed of what the session loaded, in one line: while it reloads by itself, or waits for the run's end to. */
export function changedLine(state: HarnessState): string | undefined {
  const names = state.changed.map((resource) => resource.path).join(", ");
  if (state.changed.length === 0) {
    return undefined;
  } else if (state.reloadPending) {
    return `⚠ changed: ${names} · the instructions went to the model, the rest reloads when the run ends`;
  } else {
    return `⚠ changed: ${names} · reloading`;
  }
}

/* ----- the session's search (search.ts) ----- */

const NO_MATCHES: Matches = { keys: [], counts: new Map(), positions: new Map() };

/** A query's matches on a session's branch as its model last has them (none until they are made: the workbench asks its source). */
export function matchesOf(agent: AgentModel | undefined, query: string): Matches {
  const found = agent?.found;
  return found !== undefined && found.query === query ? found.matches : NO_MATCHES;
}

/** What of a session is read, while some of it is not (undefined: all of it). */
function readOf(agent: AgentModel | undefined): SearchRead | undefined {
  return agent?.read;
}

/**
 * Whether a search moves by itself, and where to: its first match appeared (more of the session
 * loaded), or the current one is gone (another branch; `to` undefined: no match is left) — it starts
 * from where the view was.
 */
export function searchStart(state: SearchState, agent: AgentModel | undefined): { moved: false } | { moved: true; to: string | undefined } {
  const matches = matchesOf(agent, state.query);
  const stands = state.current !== undefined ? matches.counts.has(state.current) : matches.keys.length === 0;
  return stands ? { moved: false } : { moved: true, to: matches.keys[startingMatch(matches, state.originAt)] };
}

/** The search's dialog and what the transcript marks; undefined when no search is open on this session. */
function searchOf(state: SearchState | undefined, session: TabKey | undefined, agent: AgentModel | undefined): { zone: SearchZone; view: SearchView } | undefined {
  if (state === undefined || session === undefined || !sameTab(state.session, session)) {
    return undefined;
  } else {
    const matches = matchesOf(agent, state.query);
    const position = state.current !== undefined ? matches.keys.indexOf(state.current) + 1 : 0;
    return {
      zone: { query: state.query, position, total: matches.keys.length, read: readOf(agent), wrapped: state.wrapped },
      view: {
        matcher: matcherOf(state.query),
        current: state.current,
        matching: new Set(matches.keys),
        counts: matches.counts,
        opened: new Set(state.current !== undefined ? [state.current] : []),
        center: state.center,
      },
    };
  }
}

/* ----- what the window's reactions are due ----- */

/** An agent the window needs in full; `told`: its failure is the session shown's, said to the operator. */
export type WantedAgent = { hub: string; agentId: string; told: boolean };

/**
 * The agents what is shown needs followed in full and that are not: the tab's (another client opened
 * it, its hub reported it), the session's shown (a subagent chosen in its tasks block), the tab's
 * subagents' that ask.
 */
export function wantedAgents(w: WindowData): WantedAgent[] {
  const session = shownSessionOf(w, tabsOf(w.client, w.own));
  const tab = session?.tab;
  if (tab?.agent === undefined || tab.unavailable !== undefined) {
    return []; // no session shown, or no agent of it here
  } else {
    const shown = session?.agent !== undefined && session.agent.id !== tab.agent.id ? [session.agent.id] : [];
    const children = descendantsOf(w.client, tab.hub, tab.agent.id)
      .filter((child) => child.summary.waiting > 0 && !shown.includes(child.id))
      .map((child) => child.id);
    const told = [tab.agent.id, ...shown].map((agentId) => ({ hub: tab.hub, agentId, told: true }));
    return [...told, ...children.map((agentId) => ({ hub: tab.hub, agentId, told: false }))].filter((agent) => !w.client.followed(agent.hub, agent.agentId));
  }
}

/**
 * The task whose output the main area shows: where the window keeps it (`key`), its hub, the session
 * whose store holds its output and its id there (a subagent's task: the subagent's session), its
 * lines as its state tells them; in a terminal, its directory and the agent its screen comes from
 * (none without its agent: nothing of it is shown then).
 */
export type TaskTarget = { key: string; hub: string; session: string; ref: string; lines: number; agentId: string | undefined; taskId: string; tty: { cwd: string } | undefined };

export function shownTask(w: WindowData): TaskTarget | undefined {
  const session = shownSessionOf(w, tabsOf(w.client, w.own));
  const tab = session?.tab;
  const agent = modelOf(w.client, tab);
  const main = mainZoneOf(w, session);
  const tasks = agent?.state.tasks ?? [];
  // a timer has no output to read
  const command = main.kind === "task" && main.task?.kind !== "timer" ? main : undefined;
  const stored = command !== undefined && tab !== undefined ? outputOwner(command.taskId, tab.sessionId, tasks) : undefined;
  const owner = command !== undefined && tab?.agent !== undefined ? taskOwner(command.taskId, tab.agent.id, tasks) : undefined;
  const facts = command?.task?.kind === "command" ? command.task.facts : undefined;
  const tty = facts?.tty !== undefined ? { cwd: facts.cwd } : undefined;
  if (command === undefined || tab === undefined || stored === undefined) {
    return undefined;
  } else {
    return { key: taskKey(tab, command.taskId), hub: tab.hub, ...stored, lines: facts?.outputLines ?? 0, agentId: owner?.agentId, taskId: owner?.taskId ?? command.taskId, tty };
  }
}

/** Whether something of the session shown goes by time (a run, a tool, a task): its screen moves on by itself. */
export function goesByTime(w: WindowData): boolean {
  const agent = shownSessionOf(w, tabsOf(w.client, w.own))?.model;
  // a timer waiting does not: its time is drawn as it is
  return agent !== undefined && (agent.running || agent.state.tasks.some((task) => task.endedAt === undefined && task.kind !== "timer"));
}

/* ----- the screen ----- */

function editorZoneOf(w: WindowData, main: MainZone, session: ShownSession | undefined, asking: ReturnType<typeof askingOf>, search: SearchZone | undefined, mode: RunMode): EditorZone {
  const inline = session?.model?.components.filter((component) => !component.overlay).at(-1);
  if (w.keysDialog !== undefined) {
    return { kind: "keys", dialog: w.keysDialog };
  } else if (w.hubDialog !== undefined) {
    return { kind: "hub", dialog: w.hubDialog };
  } else if (search !== undefined) {
    return { kind: "search", search };
  } else if (w.picker !== undefined) {
    return { kind: "picker", picker: w.picker };
  } else if (main.kind === "newSession") {
    return { kind: "hint", hints: NEW_SESSION_HINTS };
  } else if (asking !== undefined) {
    return { kind: "interaction", ...asking };
  } else if (inline !== undefined) {
    return { kind: "component", component: inline };
  } else if (main.kind === "task") {
    return { kind: "none" };
  } else {
    return { kind: "editor", mode: editorModeOf(session, mode) };
  }
}

/** Where typed text goes: the topmost of what is shown takes it. */
function inputOf(w: WindowData, main: MainZone, editor: EditorZone, componentOverlay: boolean): Screen["input"] {
  if (w.image !== undefined) {
    return "image";
  } else if (editor.kind === "picker") {
    return "picker";
  } else if (editor.kind === "hint") {
    return "newSession";
  } else if (editor.kind === "keys") {
    return "keys";
  } else if (componentOverlay || editor.kind === "component") {
    return "component";
  } else if (editor.kind === "interaction" || editor.kind === "hub") {
    return "dialog";
  } else if (w.search !== undefined) {
    return "search";
  } else if (main.kind === "task") {
    return "task";
  } else {
    return "editor";
  }
}

/**
 * The separator whose name field is shown: the one being named, while it is among the chosen hub's
 * rows and nothing that asks takes the keyboard (a dialog, a list, the panel, the terminal: the field
 * comes back with the name it has when they close). Over the chat, a task's output or a folder's
 * choice, it is shown.
 */
const NAMING_OVER = new Set<Screen["input"]>(["editor", "task", "newSession"]);

function namingOf(w: WindowData, hub: string | undefined, sessions: readonly SessionRow[], input: Screen["input"], width: number): string | undefined {
  const naming = w.naming;
  if (naming === undefined || naming.hub !== hub) {
    return undefined;
  } else if (width < LEFT_STRIP_MIN && !w.overlays.includes("tabs")) {
    return undefined; // the lane is not shown
  } else if (!NAMING_OVER.has(input) || w.overlays.includes("panel") || w.terminal !== undefined) {
    return undefined; // something else has the keyboard now
  } else {
    return sessions.some((row) => row.kind === "separator" && row.id === naming.id) ? naming.id : undefined;
  }
}

/** Everything a UI draws, for a screen `width` columns wide and the mode the field's text asks for. */
export function screenOf(w: WindowData, width: number, editor: { mode: RunMode }): Screen {
  const { client, shown } = w;
  const tabs = tabsOf(client, w.own);
  // the session shown and the tab that frames it: everything of the session is the session's, the
  // lane's row and the tasks block the tab's
  const session = shownSessionOf(w, tabs);
  const tab = session?.tab;
  const tabModel = modelOf(client, tab);
  const agent = session?.model;
  const view = session !== undefined ? viewOf(w, session.key) : undefined;
  const hub = hubOf(client, shown, w.restoredHub);
  const hubTabs = tabs.filter((candidate) => candidate.hub === hub);

  // a folder's choice shown: no session is (tab is undefined), nothing of one is drawn
  const main = mainZoneOf(w, session);
  const choice = main.kind === "newSession" ? main.choice : undefined;
  const searching = searchOf(w.search, session?.key, agent);
  const editorZone = editorZoneOf(w, main, session, askingOf(w, session), searching?.zone, editor.mode);
  const componentOverlay = agent?.components.filter((component) => component.overlay).at(-1);

  // a command's view is its output alone: nothing of the chat under it
  const bare = editorZone.kind === "none";
  const queue = bare ? undefined : agent?.session?.queue;
  const statuses = Object.values(agent?.status ?? {});
  const footerHub = tab?.hub ?? choice?.hub ?? "";
  const sessions = sessionRowsOf(client, w.own, hubTabs, hub);
  const input = inputOf(w, main, editorZone, componentOverlay !== undefined);
  return {
    strips: { left: width >= LEFT_STRIP_MIN },
    hubs: hubRowsOf(client, w.holdsHome),
    hub,
    tabs: hubTabs,
    sessions,
    naming: namingOf(w, hub, sessions, input, width),
    active: tab !== undefined ? hubTabs.indexOf(tab) : -1,
    newSession: choice?.hub,
    tab,
    session: session?.key,
    agent,
    tabModel,
    items: tab !== undefined ? itemsOf(tab, tabModel?.state, w.tasksSeen.get(tab.sessionId), w.now) : [],
    selected: tab !== undefined ? viewOf(w, tab).selected : "session",
    zones: {
      main,
      aboveEditor: {
        queue: [...(queue?.steering ?? [])],
        queueHint: `${w.keymap.hint("queue.edit")} edit`,
        running: !bare && agent?.running === true ? runningLabel(agent.state.mode) : undefined,
        changed: !bare && agent !== undefined ? changedLine(agent.state) : undefined,
        status: bare ? [] : statusLinesOf(w, tabs, session),
        widgets: bare ? [] : Object.values(agent?.widgets ?? {}).flat(),
      },
      editor: editorZone,
      footer: bare ? undefined : { hub: footerHub, account: footerHub !== "" ? client.account(footerHub) : undefined, agent, menuKey: w.keymap.hint("panel.toggle") },
      extensionStatus: !bare && statuses.length > 0 ? statuses.join(" · ") : undefined,
      overlays: w.overlays.filter((overlay) => (overlay === "tabs" ? width < LEFT_STRIP_MIN : true)),
      componentOverlay,
    },
    image: w.image,
    input,
    toolsExpanded: view?.expanded ?? false,
    view,
    prefill: w.prefill,
    openUrl: w.link,
    relays: [...w.relays],
    terminal: w.terminal,
    search: searching?.view,
    reveal: w.reveal,
    restore: w.restored,
  };
}
