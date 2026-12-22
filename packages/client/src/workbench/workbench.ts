// The workbench every UI draws: the tabs of open sessions (left), the items of the active session
// (right: the session itself and its tasks: commands and subagents), what the main area shows, and
// the one glyph each row carries. Each hub keeps its tabs and their drafts (its workspace), shared by
// all the user's UIs; which tab is active and which item is selected are this client's own.

import { systemClock, type Clock } from "#protocol/clock.ts";
import { CLOCK_TICK_MS } from "../spinner.ts";
import type { BridgedComponent, ComponentMouse, Favorite, LoginProvider, MagicContextModel, MagicContextSetting, MagicContextSource, MagicContextView, ModelChoice, ModelListing } from "#protocol/hap.ts";
import { helpItems } from "./help.ts";
import type { CompletionSource } from "../input/completion.ts";
import { clampLevel, familyRefs, joinThinking, splitThinking } from "#protocol/model-ref.ts";
import type { TreeRow } from "#protocol/tree.ts";
import { modeOfText } from "#protocol/modes.ts";
import { uiTheme } from "#protocol/ui-theme.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import type { AgentInfo, AgentSummary, BundleNews, WorkspaceData, WorkspaceTab } from "#protocol/hub.ts";
import type { TabRef } from "#protocol/workspace-changes.ts";
import { problemText } from "#protocol/documents/document.ts";
import { RequestError } from "../connection.ts";
import type { HarnessState, RunMode } from "#protocol/state.ts";
import type { ActionId } from "../input/actions.ts";
import { keymapOf, type Keymap } from "../input/policy.ts";
import type { AgentModel, TranscriptItem } from "../model/agent-model.ts";
import { agentKey, hubUnavailable, type ClientModel, type HubAgent, type HubApi } from "../model/client-model.ts";
import { HubDialog } from "./hub-dialog.ts";
import { KeysDialog } from "./keys-dialog.ts";
import { OFFER_SETTING } from "../model/mcp-lending.ts";
import type { TerminalModel } from "../model/terminal-model.ts";
import { Pursuit } from "../model/pursuit.ts";
import { Prefetch, PREFETCH_RECHECK_MS, prefetchMode, type PrefetchTarget } from "../model/prefetch.ts";
import { watchStalls } from "#protocol/stall-watch.ts";
import { NewSession } from "./new-session.ts";
import { Drafts, type DraftField, type DraftWrite } from "./drafts.ts";
import { CallbackRelays, type CallbackRelay } from "./callback-relays.ts";
import type { CallbackResponse } from "#protocol/callback.ts";
import { taskHeading, type TaskHeading } from "./task-view.ts";
import { failedPhase, updateRows, updateStatusLine, type UpdateRowId } from "./update-section.ts";
import { isBackground, taskEnded, taskLabel, type CommandTask, type SubagentTask, type Task } from "#protocol/tasks.ts";
import { terminalText } from "#protocol/terminal-text.ts";
import { findMatches, matcherOf, startingMatch, type Matcher, type Matches } from "./search.ts";
import type { ScrollAnchor } from "./view-state.ts";
import { DEFAULT_VIEW, type TabView, type ViewStateStore, type WindowState } from "./view-state.ts";

/** A window's state is kept at most this often. */
export const VIEW_SAVE_MS = 500;

/** Screen widths (columns; the app converts them to `ch`) below which a strip hides behind an overlay. */
export const LEFT_STRIP_MIN = 72;
/** How long a notice stays in the status line. */
export const NOTICE_MS = 15_000;
/** How often an open task view refreshes its output. */
export const TASK_OUTPUT_MS = 700;
/** The characters of a task's output a client keeps (the log has all of it). */
const TASK_OUTPUT_KEPT = 256 * 1024;

export type PickerItem = { value: string; label: string; description?: string };

/**
 * A choice from a list, drawn in the editor's place. `custom`: the typed text is a choice of its
 * own when no item matches (a directory, a name). `scopes`: lists to switch between with Tab (the
 * model's favorites and all models); `items` are the shown scope's.
 */
export type Picker = {
  id: string;
  title: string;
  items: PickerItem[];
  choose(value: string): Promise<void>;
  custom?: string;
  scopes?: { title: string; items: PickerItem[] }[];
  scope?: number;
  /** The scopes as they are now, made again when the list switches to another (a model list's favorites). */
  rescope?: () => { title: string; items: PickerItem[] }[];
  /** A model list: each row's star and thinking level (←→ change the level, Space the star). */
  models?: ModelRows;
  /** The item selected when the list opens (the one the operator came back from). */
  initial?: string;
};

/** The items a list's filter keeps: those whose label and description hold every word typed. */
export function filterPickerItems(items: readonly PickerItem[], filter: string): PickerItem[] {
  const words = filter.toLowerCase().split(/\s+/).filter((word) => word !== "");
  return items.filter((item) => words.every((word) => `${item.label} ${item.description ?? ""}`.toLowerCase().includes(word)));
}

/**
 * A row of a model list while it is open: whether it is a favorite, whether new sessions start with
 * it (the default: a favorite too), its thinking levels, the one chosen (none: it has none).
 */
export type ModelRow = { favorite: boolean; default: boolean; levels: string[]; level: string | undefined };

/** What a model list adds to its picker: the rows' state, a level step, a star's toggle, the default. */
export type ModelRows = {
  row(value: string): ModelRow | undefined;
  /** The row's next (1) or previous (-1) level, stopping at its ends: at once in the list, kept when the promise settles. */
  step(value: string, delta: 1 | -1): Promise<void>;
  /** The row into the favorites (its level pinned) or out of them; the default stays in. */
  toggle(value: string): Promise<void>;
  /** The row, at its level, the model new sessions start with (Ctrl+Space). */
  makeDefault(value: string): Promise<void>;
  /** Why the favorites cannot change (they are the project's). */
  locked?: string;
};

/**
 * How a model list opens: `refs` the family references too; `current` the level rows start at (the
 * session's, magic-context's); `initial` the row selected.
 */
type ModelPickOptions = { refs: boolean; current: string | undefined; initial?: string };

/** A key and what it does, for a list's hint line: drawn as pi draws key hints (`tab favorites/all`). */
export type KeyHint = { key: string; does: string };

/** The hint line of a picker: every key it takes, each with what it does. */
/** The keys of choosing a new session's folder, in the editor's place. */
export const NEW_SESSION_HINTS: KeyHint[] = [
  { key: "↑↓", does: "select" },
  { key: "→", does: "open" },
  { key: "←", does: "up" },
  { key: "type", does: "filter" },
  { key: "enter", does: "create here" },
  { key: "esc", does: "cancel" },
];

export function pickerHints(picker: Picker): KeyHint[] {
  return [
    { key: "↑↓", does: "select" },
    ...(picker.models !== undefined ? [{ key: "←→", does: "thinking" }, ...(picker.models.locked === undefined ? [{ key: "space", does: "favorite" }] : [])] : []),
    ...(picker.scopes !== undefined && picker.scopes.length > 1 ? [{ key: "tab", does: picker.scopes.map((scope) => scope.title.toLowerCase()).join("/") }] : []),
    { key: "type", does: picker.custom !== undefined ? `filter or ${picker.custom}` : "filter" },
    { key: "enter", does: "choose" },
    { key: "esc", does: "cancel" },
  ];
}

/** What lies over the screen: the harness panel (on the right) and the left strip when the screen is too narrow for it. */
export type OverlayKind = "panel" | "tabs";

/**
 * A row of the strip's top block: a hub this client reaches (its own first, named `inprocess` in
 * the window that holds it), one glyph for all its sessions: ◌ connecting, ⊘ offline, ◆ one waits
 * for the operator, ● something works.
 */
export type HubRow = { name: string; label: string; glyph: "◌" | "⊘" | "◆" | "●" | "" };

export type StatusLine = { level: "info" | "warning" | "error"; text: string };

/** Whether opening a tab waits for its agent (`wait`), or starts it in the background (a window's start). */
export type AgentWait = "wait" | "background";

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

/** The line above a subagent's transcript: its name and task, state, model. */
export function subagentHeading(main: Extract<MainZone, { kind: "subagent" }>): string {
  const subagent = main.subagent;
  const model = subagent?.facts.model;
  return [
    `${subagent !== undefined ? taskLabel(subagent) : "subagent"} · ${main.id}`,
    subagent?.state ?? "gone",
    ...(model !== undefined ? [model] : []),
    "the editor steers it while it runs",
  ]
    .filter((part) => part !== "")
    .join(" · ");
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

/** What the main area shows: the session's transcript, the choice of a new session's folder, a command's output, a subagent's transcript. */
export type MainZone =
  | { kind: "transcript" }
  /** Choosing where a new session starts (Ctrl/Alt+N, + new). */
  | { kind: "newSession"; choice: NewSession }
  /** A command: its heading (undefined: the task is gone) above its output. */
  | { kind: "task"; taskId: string; task: CommandTask | undefined; heading: TaskHeading | undefined; output: string }
  /** A subagent's task: the task (undefined: gone) and its agent's transcript. */
  | {
      kind: "subagent";
      id: string;
      subagent: SubagentTask | undefined;
      agent: AgentModel | undefined;
    };

export type EditorZone =
  | { kind: "editor"; mode: RunMode }
  /** `from`: the subagent that asks (an interaction of a subagent of this session). */
  | { kind: "interaction"; request: InteractionRequest; from?: string }
  | { kind: "picker"; picker: Picker }
  /** The /hub dialog: a hub's network access and devices, adding a device. */
  | { kind: "hub"; dialog: HubDialog }
  /** /cfg:keys: the operator's own keys of the actions. */
  | { kind: "keys"; dialog: KeysDialog }
  /** The keys of what the main zone shows in place of the editor (choosing a folder). */
  | { kind: "hint"; hints: KeyHint[] }
  /** An extension's component drawn in the agent (terminal clients only; others say they cannot show it). */
  | { kind: "component"; component: BridgedComponent }
  /** The session's search (Ctrl/Alt+F): its field and where it stands. */
  | { kind: "search"; search: SearchZone }
  /** Nothing: a command's output takes the window down to its bottom (no field, nothing above it, no footer). */
  | { kind: "none" };

/**
 * The search's dialog: the query, the current match's place among the blocks that match (1-based;
 * 0: none), how much of the session is read while the rest comes (more may match), whether the last
 * step went round.
 */
export type SearchZone = { query: string; position: number; total: number; read: SearchRead | undefined; wrapped: boolean };

/** How much of a session the search has looked through while the rest is read: entries of the branch. */
export type SearchRead = { entries: number; of: number };

/** The words of where a search stands, every client's: `no match`, `2 of 5`, and how much is read while the rest comes. */
export function searchCountText(zone: SearchZone): string {
  const reading = zone.read !== undefined ? ` · read ${zone.read.entries} of ${zone.read.of}` : "";
  return zone.total === 0 ? `${zone.read !== undefined ? "no match yet" : "no match"}${reading}` : `${zone.position} of ${zone.total}${zone.read !== undefined ? "+" : ""}${reading}`;
}

/** What of a session is read, while some of it is not (undefined: all of it). */
function readOf(agent: AgentModel | undefined): SearchRead | undefined {
  if (agent === undefined || agent.complete) {
    return undefined;
  } else {
    const missing = agent.gaps.reduce((sum, gap) => sum + gap.to - gap.from, 0);
    return { entries: agent.count - missing, of: agent.count };
  }
}

/**
 * What the transcript shows of the search: the rule (smart case), the block of the current match,
 * the blocks that match and their counts, the blocks the search opened, and `center`, which changes
 * each time the current match does (the UI puts its line in the middle then).
 */
export type SearchView = { matcher: Matcher; current: string | undefined; matching: ReadonlySet<string>; counts: ReadonlyMap<string, number>; opened: ReadonlySet<string>; center: number };

/** The zones of the main area (top to bottom) and what lies over the screen — the same in every UI. */
export type Zones = {
  main: MainZone;
  /**
   * Between the transcript and the field, top to bottom: the queued messages (a click or `queueHint`'s
   * key takes them back into the field), the run going on (`PLANNING`, `BUILDING`, after a
   * spinner the UI turns), the window's own lines (fresh notices, a session starting or unavailable,
   * sessions waiting), the extensions' widgets next to the field.
   */
  aboveEditor: {
    queue: { kind: "steer" | "next"; text: string }[];
    queueHint: string;
    running: string | undefined;
    /** What changed of what the session loaded, until it reloads (a press reloads it). */
    changed: string | undefined;
    status: StatusLine[];
    widgets: string[];
  };
  editor: EditorZone;
  /** Under the field: the session's gate line and its place, model and cost (the footer), then the extensions' statuses. */
  /** `account`: `user@host` the session's hub (and its agents) run as. */
  /** `menuKey`: the panel's key as the window reads it now (`ctrl+\`), said at the gate line's end as `[ctrl+\] for menu`. */
  footer: { hub: string; account: string | undefined; agent: AgentModel | undefined; menuKey: string } | undefined;
  extensionStatus: string | undefined;
  overlays: OverlayKind[];
  /** An extension's overlay component drawn in the agent, over the screen. */
  componentOverlay: BridgedComponent | undefined;
};

/** Where typed text goes now (`image`: a picture shown over the window, a dialog: Esc closes it). */
export type InputTarget = "editor" | "dialog" | "picker" | "component" | "keys" | "search" | "task" | "subagent" | "newSession" | "image";

/** A picture shown over the window (the window's own view: a click on an image of a row). */
export type ShownImage = { uri: string; label: string };


export type Screen = {
  strips: { left: boolean };
  /** The strip's three blocks: the hubs, the chosen hub's sessions, the active session's items. */
  hubs: HubRow[];
  hub: string | undefined;
  /** The chosen hub's tabs (each with its index among all tabs); `active` indexes these. */
  tabs: Tab[];
  active: number;
  /** A new session being placed on this node: its row in the sessions block. */
  newSession: string | undefined;
  tab: Tab | undefined;
  agent: AgentModel | undefined;
  items: Item[];
  selected: string;
  zones: Zones;
  input: InputTarget;
  /** A picture shown over the window (Esc closes it). */
  image: ShownImage | undefined;
  toolsExpanded: boolean;
  /** What the active tab left: its draft, where it was scrolled (a UI restores them when the tab comes back). */
  view: TabView | undefined;
  /** Text for the editor: a UI puts it in once per `key` (the agent's setEditorText, a branch's message). */
  prefill: { key: string; text: string } | undefined;
  /**
   * The last link a session shown asked the operator's browser to open: a UI opens it once per `key`
   * (Workbench.takeLinks: each link is taken once by the window; one that came to a session not shown
   * stays in its notice and is never opened later).
   */
  openUrl: { key: string; url: string } | undefined;
  /** Sign-ins' ways back this window listens for (a UI that listens: the TUI), passed on to their hubs (Workbench.relay). */
  relays: CallbackRelay[];
  /** The active session's terminal, shown over the main area (Ctrl/Alt+/): the UI opens it at its size. */
  terminal: TerminalModel | undefined;
  /** The search, while it is open: what the transcript marks. */
  search: SearchView | undefined;
  /** Changes when the workbench puts the view back (a search left with Esc): the UI scrolls to `view.scroll` then. */
  restore: number;
  /** An item to bring into sight at the top (a document the help shows): the UI scrolls to it once per `seq`. */
  reveal: { key: string; seq: number } | undefined;
};

export type PanelId = "madness" | "name" | "dependencies" | "hub" | "logs" | "restart" | UpdateRowId | "lend.browser" | "keep.awake" | "mc.historian" | "mc.memory" | "mc.dreamer";

/**
 * A row of the harness panel (Ctrl+\): a toggle (on/off, its tone when on) keeps the panel open; an
 * action (with a hint on the right) closes it, so what it shows is not under the panel; a text field
 * takes typing as soon as it is selected and applies it as it is typed (editSessionName). A row is
 * never hidden: one that cannot change now is `disabled` (drawn dim, its keys do nothing), its
 * `note` saying whose it is where that is why (`project`).
 */
export type PanelItem =
  | { kind: "toggle"; id: PanelId; label: string; tone: "success" | "error"; on: boolean; disabled?: boolean; note?: string }
  | { kind: "value"; id: PanelId; label: string; value: string; disabled?: boolean; note?: string }
  | { kind: "text"; id: PanelId; label: string; value: string; placeholder: string }
  | { kind: "action"; id: PanelId; label: string; hint: string; tone?: "error" | "accent"; disabled?: boolean };

/** A typed session name goes to the session this long after the last key (pi writes an entry per change). */
export const NAME_APPLY_MS = 400;

export type PanelSection = { title: string; items: PanelItem[] };

/** The window's own bundle, as the client's process knows it (the TUI's: cli/src/update.ts). */
export type UpdateHook = {
  /** The update section of the dependencies report. */
  lines(): string[];
  /** What is new for the window's own bundle (none: nothing): told over the field until it starts anew. */
  news?(): BundleNews | undefined;
  /**
   * Applies an update of `hub` (the window's own machine's) in the window's terminal: the window ends,
   * `harness update <what>` asks there what it needs (a password), harness starts again. None: the
   * hub applies it apart from itself.
   */
  apply?: { hub: string; run(what: "switch" | "rollback"): Promise<void> };
};

/**
 * One row glyph, by priority: unavailable, waiting for the operator, failed (unseen), running, done
 * (unseen), nothing; ◌ a hub connecting, ≈ a background process living.
 */
export type Glyph = "◌" | "⊘" | "◆" | "✗" | "●" | "≈" | "✓" | " ";

/** A tab of a hub's workspace, with the hub. `seen`: the last activity the user has seen (ms), which clears ✓ and ✗. */
export type TabRecord = { hub: string; sessionId: string; sessionFile?: string; cwd: string; seen?: number };

export type Tab = TabRecord & {
  agent: HubAgent | undefined;
  glyph: Glyph;
  title: string;
  mode: RunMode;
  /** Why the tab cannot open now (its hub is offline, its session is gone). */
  unavailable: string | undefined;
  /** Its index among all tabs (what activate, goto and closeTab take). */
  index: number;
  /** A session without a message yet: this window's alone until its first message. */
  draft: boolean;
};

export type ItemKind = "session" | "task" | "subagent";

/** `mode`: the color of a task's text — its result mode (the mode its end is handled in). */
export type Item = { kind: ItemKind; id: string; label: string; detail: string; glyph: Glyph; mode?: RunMode };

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

/**
 * A task's glyph, of either kind: running (a background process: living), waiting for the operator,
 * and an end not seen yet (a stop on purpose has none).
 */
export function taskGlyph(task: Task, seen: number | undefined): Glyph {
  switch (task.state) {
    case "running":
      return isBackground(task) ? "≈" : "●";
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

/** A hub event (telemetry JSONL) as one line: time, event, its fields. */
function logLine(line: string): string {
  try {
    const { at, event, ...rest } = JSON.parse(line) as { at?: string; event?: string; [key: string]: unknown };
    const fields = Object.entries(rest).map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`);
    return [at?.slice(11, 19) ?? "", event ?? "?", ...fields].join(" ");
  } catch {
    return line;
  }
}

/** A model of magic-context's as the panel shows it: the reference it follows with what it names now, or the model. */
function modelValue(model: MagicContextModel | undefined): string {
  if (model?.model === undefined) {
    return "";
  } else if (model.ref !== undefined) {
    return `${joinThinking(model.ref, model.thinking)} → ${model.model.slice(model.model.indexOf("/") + 1)}`;
  } else {
    return joinThinking(model.model, model.thinking);
  }
}

/** The commands every UI runs itself (Workbench.clientCommand). */
export const CLIENT_COMMANDS: { name: string; description: string }[] = [
  { name: "new", description: "New session" },
  { name: "open", description: "Open a session" },
  { name: "help", description: "Keys, commands, what the session loaded; harness's documents" },
  { name: "model", description: "Choose the model" },
  { name: "login", description: "Log in to a provider on this session's hub" },
  { name: "logout", description: "Remove a provider's login on this session's hub" },
  { name: "hub", description: "The hub's network access and devices; add a device (a link and its QR code)" },
  { name: "tree", description: "Move to another point of the session's tree" },
  { name: "fork", description: "Copy this session into a folder you choose (its own first): its whole history in a new tab beside it" },
  { name: "settings", description: "Theme, message queues, keys" },
  { name: "cfg:keys", description: "Your keys for the actions and commands: press one on a row to set it" },
  { name: "browser", description: "This machine's browser: opened, or brought to the front" },
  { name: "bash", description: "Run a command yourself; the model sees it and its output" },
  { name: "bash-quiet", description: "Run a command yourself, kept out of the model's context" },
  { name: "export", description: "The session as an HTML page (optionally: where to write it)" },
  { name: "quit", description: "Quit (a hub this window holds stops with it)" },
];

/**
 * The client's commands no key is given (/cfg:keys): those that are actions already (their keys are
 * the actions'), and those that do nothing without an argument.
 */
const NO_KEY_COMMANDS = new Set(["new", "open", "help", "model", "quit", "logout", "bash", "bash-quiet"]);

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

/** The workspace tabs of every hub the client knows, the home hub's first, as records naming their hub. */
export function tabRecords(client: ClientModel): TabRecord[] {
  const hubs = [...client.workspaces.keys()].sort((a, b) => (a === client.home ? -1 : b === client.home ? 1 : 0));
  return hubs.flatMap((hub) =>
    (client.workspaces.get(hub)?.tabs ?? []).map((tab): TabRecord => ({ hub, sessionId: tab.sessionId, sessionFile: tab.sessionFile, cwd: tab.cwd, ...(tab.seen !== undefined ? { seen: tab.seen } : {}) })),
  );
}

/** A record as a change of its hub's workspace names it (the hub is the workspace's own). */
function tabRef(record: TabRecord): TabRef {
  return { sessionId: record.sessionId, sessionFile: record.sessionFile ?? "", cwd: record.cwd };
}

/** What an action without a session says. */

/** What names a tab: its session on its hub. */
export type TabKey = { hub: string; sessionId: string };

/**
 * What a window shows: a session, or the choice of a new session's folder (with the session it goes
 * back to). One value: the screen and every action follow the same thing, never a session out of sight.
 */
type Shown = { kind: "session"; key: TabKey } | { kind: "choice"; choice: NewSession; back?: TabKey };

/** Whether a record is a tab's: the same session on the same hub. */
/** The item a scroll anchor is at; undefined while it follows the end. */
function anchorKey(anchor: ScrollAnchor): string | undefined {
  return anchor === "follow" ? undefined : anchor.key;
}

function sameTab(record: TabKey, tab: TabKey): boolean {
  return record.hub === tab.hub && record.sessionId === tab.sessionId;
}

/** A task's output is kept by its session and number: tasks of other sessions have the same numbers. */
/** What is kept of a cut output: from its first whole line (a cut line could start inside an escape sequence). */
function keptLines(text: string): string {
  const newline = text.indexOf("\n");
  return newline !== -1 ? text.slice(newline + 1) : text;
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

function taskKey(tab: TabKey, taskId: string): string {
  return `${tab.hub}/${tab.sessionId}/${taskId}`;
}

/** The task whose output the main area shows: where it is kept and the agent it is read from. */
type TaskTarget = { key: string; hub: string; agentId: string; taskId: string };

/** Whether a session's transcript has a message of its conversation (the user's or the assistant's). */
function talked(model: AgentModel | undefined): boolean {
  return model?.items.some((item) => item.kind === "message" && (item.message.role === "user" || item.message.role === "assistant")) ?? false;
}

export type WorkbenchOptions = {
  /** Where new sessions start (the client's working directory). */
  cwd?: string;
  clock?: Clock;
  update?: UpdateHook;
  /** The themes this UI can draw (`ui.theme` names). */
  themes?: () => string[];
  /** Settings only this kind of UI has (the app's fonts and notifications): rows of /settings. */
  uiSettings?: () => UiSetting[];
  /** Brings a file of a hub to this device (the app downloads it); without it the path is shown. */
  offerFile?: (node: string, path: string) => void;
  /** Whether this window holds its home hub (the TUI's local hub in its process): its row reads `inprocess`. */
  holdsHome?: () => boolean;
  /** `+ add` of the hubs block: pairs this client with a hub (its address, a one-time code). */
  addHub?: (url: string, code: string) => Promise<void>;
  /** Puts text on the device's clipboard (a pairing link). */
  copyText?: (text: string) => void;
  /** Where this window keeps its state between starts (view-state.ts); none: nothing is kept. */
  viewStore?: ViewStateStore;
  /** Loads sessions ahead in the background (prefetch.ts); on by default, `ui.prefetch` tunes it. */
  prefetch?: boolean;
  /** Whether this window listens on its machine's ports for sign-ins of other machines' hubs (callback-relays.ts): the TUI. */
  relays?: boolean;
};

/** A row of /settings a UI adds: choosing it runs `choose` (which may open its own list). */
export type UiSetting = { value: string; label: string; description?: string; choose(): void | Promise<void> };

export class Workbench {
  readonly client: ClientModel;
  /** What the window shows (Shown); nothing before its start shows something. */
  private shown: Shown | undefined;
  /** The shown session's place among its hub's tabs: where its neighbour is taken from when it goes. */
  private shownPlace = 0;
  /** The hub the window was left on (its state), until it shows something. */
  private restoredHub: string | undefined;
  /** The last active tab of each hub (choosing a hub opens it again). */
  private readonly lastActive = new Map<string, string>();
  /**
   * Tabs of sessions that are new ones still (no message, no draft, no name): this window's alone;
   * once they differ they join their hub's workspace (writeDraft, joinTalked).
   */
  private drafts: TabRecord[] = [];
  private readonly holdsHome: () => boolean;
  private readonly addHub: WorkbenchOptions["addHub"];
  private readonly copyText: (text: string) => void;
  picker: Picker | undefined;
  /** The /hub dialog, in the editor's place. */
  hubDialog: HubDialog | undefined;
  /** /cfg:keys, in the editor's place. */
  keysDialog: KeysDialog | undefined;
  overlays: OverlayKind[] = [];
  /** The picture shown over the window, if any. */
  private shownImage: ShownImage | undefined;
  /**
   * The open search: its tab, query, the block of its current match (undefined: none yet), where
   * the view was when it opened (Esc returns there), whether the last step went round, and a count
   * of the current match's changes (the UI centers its line on each).
   */
  private searchState: { tab: TabKey; query: string; current: string | undefined; origin: ScrollAnchor; wrapped: boolean; center: number } | undefined;
  /** The last query's matches, kept while the session's items and the query are the same. */
  private searchCache: { items: readonly TranscriptItem[]; query: string; matches: Matches } | undefined;
  /** Counts the views the workbench put back (Screen.restore). */
  private restored = 0;
  /** The client's own directory (the TUI's); undefined: new sessions ask for one (the app). */
  private readonly cwd: string | undefined;
  private readonly clock: Clock;
  private readonly update: UpdateHook | undefined;
  private readonly themes: () => string[];
  private readonly uiSettings: () => UiSetting[];
  private readonly offerFile: ((node: string, path: string) => void) | undefined;
  private prefill: Screen["prefill"];
  private prefillCounter = 0;
  private readonly agentPrefillSeen = new WeakMap<AgentModel, number>();
  /** What each tab left (by `node/sessionId`): this window's own, kept by its store. */
  private readonly views = new Map<string, TabView>();
  private readonly viewStore: ViewStateStore | undefined;
  private viewSave: unknown;
  /** Tasks seen per session: the last task end the user has looked at. */
  private readonly tasksSeen = new Map<string, number>();
  private notice: { level: "info" | "warning" | "error"; message: string; at: number } | undefined;
  /**
   * The output of the tasks shown, by `node/sessionId/taskId` (a task's number is its session's
   * own): the text kept (its whole lines within the last TASK_OUTPUT_KEPT characters), as a
   * terminal's lines would show it (`shown`, terminal-text.ts), and where the next read starts.
   */
  private readonly taskOutputs = new Map<string, { text: string; shown: string; next: number }>();
  private taskTimer: unknown;
  /** The task whose output is read: its key and the agent it is read from. */
  private taskShown: string | undefined;
  /** The message being written in each tab, against its hub's (drafts.ts). */
  private readonly draftSync: Drafts;
  /** The workspaces the drafts were last held against, each with its connection: another one of either, and they follow it. */
  private readonly draftsFollowed = new Map<string, { workspace: WorkspaceData; over: HubApi | undefined }>();
  /** Sign-ins' ways back from this machine's browser to other machines' hubs. */
  private readonly callbacks: CallbackRelays;

  constructor(client: ClientModel, options: WorkbenchOptions = {}) {
    this.client = client;
    this.callbacks = new CallbackRelays({
      listens: options.relays === true,
      home: () => this.client.home,
      connected: (hub) => this.client.connections.has(hub),
      request: (hub, args) => this.client.connection(hub).request("callback_relay", args),
      notify: (message) => this.notify("warning", message),
      changed: () => this.client.changed(),
      log: (event, data) => this.client.log.info(event, data),
    });
    this.cwd = options.cwd;
    this.clock = options.clock ?? systemClock;
    this.draftSync = new Drafts({
      hubText: (key) => {
        const shared = this.client.workspaces.get(key.hub)?.tabs.find((candidate) => candidate.sessionId === key.sessionId);
        return shared !== undefined ? (shared.draft?.text ?? "") : undefined;
      },
      editing: (key) => this.client.workspaces.get(key.hub)?.editing.includes(key.sessionId) === true,
      write: (key, text, base) => this.writeDraft(key, text, base),
      displaced: (key, why) => {
        const title = this.tabs().find((candidate) => sameTab(candidate, key))?.title ?? key.sessionId.slice(0, 8);
        this.notify("warning", why === "conflict" ? `the draft of ${title} changed in another window first: yours is one undo away` : `the draft of ${title} is open in the prompt editor: yours is one undo away`);
      },
      changed: () => this.client.changed(),
      clock: this.clock,
    });
    this.update = options.update;
    this.themes = options.themes ?? (() => []);
    this.uiSettings = options.uiSettings ?? (() => []);
    this.offerFile = options.offerFile;
    this.holdsHome = options.holdsHome ?? (() => false);
    this.addHub = options.addHub;
    this.copyText = options.copyText ?? (() => this.notify("warning", "this client cannot copy"));
    this.viewStore = options.viewStore;
    if (options.prefetch !== false) {
      const prefetch = new Prefetch(
        client,
        () => this.prefetchTargets(),
        () => this.clock.now(),
        (target) => {
          // a tab's file is gone: the tab goes, unless it holds a draft (its file was never
          // written: its agent starts it with its own id); a session of a hub's list is only left out
          const tab = this.tabs().find((candidate) => candidate.hub === target.hub && candidate.sessionId === target.sessionId);
          if (tab !== undefined && this.draftText(tab) === "") {
            void this.removeGoneTab(tab).catch((error: unknown) => this.notify("error", error instanceof Error ? error.message : String(error)));
          } else {
            // not a tab of this window, or a session not written yet
          }
        },
      );
      this.prefetch = prefetch;
      // the window's thread: what was being loaded when it was held
      this.stopStallWatch = watchStalls((ms) => {
        const loading = prefetch.current;
        client.log.warn("loop_stall", { ms, ...(loading !== undefined ? { prefetch: { hub: loading.hub, session: loading.sessionId, agent: loading.agent, file: loading.file } } : {}) });
      });
      // a pass when the window's sessions change, and at most once a minute for the lists' changes
      client.onChange(() => {
        const now = this.clock.now();
        const targets = this.prefetchTargets();
        const signature = JSON.stringify([prefetchMode(client.ui.values), targets]);
        if (signature !== this.prefetchSignature || now - this.prefetchAt >= PREFETCH_RECHECK_MS) {
          this.prefetchSignature = signature;
          this.prefetchAt = now;
          prefetch.kick();
        } else {
          // nothing new to load
        }
      });
    } else {
      this.prefetch = undefined;
    }
    // a window's own session joins the workspace once its transcript has a message; the drafts
    // follow their hubs' workspaces
    client.onChange(() => {
      this.joinTalked();
      this.followDrafts();
      this.followShown();
      this.seeShown();
    });
    client.onEditorClosed = (hub, session, text) => this.editorClosed(hub, session, text);
    client.onTerminalFailed = (reason) => this.notify("error", `terminal: ${reason}`);
    client.onWorkspaceRefused = (hub, reason) => this.notify("warning", `hub ${hub} did not take the change of its tabs: ${reason}`);
    client.onDocumentProblem((hub, problem) => this.notify(problem.problem === "newer" ? "warning" : "error", `${hub !== undefined ? `hub ${hub}: ` : ""}${problemText(problem)}`));
  }

  /**
   * Whether the window waits on anything of its own: a request in flight, a pass loading ahead, a
   * tab's agent starting. What a hub sends by itself (an agent's records) is not waited on.
   */
  busy(): boolean {
    return this.busyWith().length > 0;
  }

  /** What the window waits on now (busy), named: requests and calls in flight, a pass loading ahead, agents starting. */
  busyWith(): string[] {
    return [...this.client.inFlightNow(), ...(this.prefetch?.busy === true ? ["prefetch"] : []), ...[...this.starting.keys()].map((key) => `starting ${key}`)];
  }

  /** Told whenever something the window waited on ended: it may be idle now (busy). */
  onSettled(listener: () => void): () => void {
    const offs = [this.client.onSettled(listener), this.prefetch?.onSettled(listener) ?? (() => true)];
    this.settledListeners.add(listener);
    return () => {
      for (const off of offs) {
        off();
      }
      this.settledListeners.delete(listener);
    };
  }

  private readonly settledListeners = new Set<() => void>();

  private readonly prefetch: Prefetch | undefined;
  private prefetchSignature = "";
  private prefetchAt = 0;
  /** When each tab was last active (the order tabs are loaded ahead in). */
  private readonly usedAt = new Map<string, number>();

  /** The window's tabs to load ahead: the active one, then by their last use. */
  private prefetchTargets(): PrefetchTarget[] {
    const active = this.activeTab();
    const used = (tab: Tab): number => (active !== undefined && sameTab(tab, active) ? Infinity : (this.usedAt.get(`${tab.hub}/${tab.sessionId}`) ?? 0));
    return this.tabs()
      .filter((tab) => tab.unavailable === undefined)
      .sort((a, b) => used(b) - used(a))
      .map((tab) => ({ hub: tab.hub, sessionId: tab.sessionId, cwd: tab.cwd, agent: tab.agent?.id, file: tab.sessionFile ?? tab.agent?.sessionFile }));
  }

  private stopStallWatch: () => void = () => undefined;

  /** Stops loading ahead (the window closes). */
  stopPrefetch(): void {
    this.prefetch?.stop();
    this.stopStallWatch();
  }

  /* ----- what each tab left (view-state.ts) ----- */

  /** What a tab left: its draft, its scroll, its expanded output, its item. */
  view(tab: TabKey): TabView {
    return this.views.get(`${tab.hub}/${tab.sessionId}`) ?? DEFAULT_VIEW;
  }

  /**
   * Changes what a tab left. Drafts and scrolling change as the operator types and scrolls: kept
   * quietly; what the screen shows (the item, expanded output) redraws.
   */
  updateView(tab: TabKey, change: Partial<TabView>): void {
    this.views.set(`${tab.hub}/${tab.sessionId}`, { ...this.view(tab), ...change });
    this.scheduleViewSave();
    if (change.selected !== undefined || change.expanded !== undefined || change.open !== undefined) {
      this.client.changed();
    } else {
      // the UI has it already
    }
  }

  /** The window's state to keep: the views of the tabs there are, the session shown, the hub of what is shown. */
  windowState(): WindowState {
    const tabs = this.tabs();
    const active = this.activeTab();
    const hub = this.shownHub();
    return {
      tabs: Object.fromEntries(tabs.filter((tab) => !tab.draft).flatMap((tab) => (this.views.has(`${tab.hub}/${tab.sessionId}`) ? [[`${tab.hub}/${tab.sessionId}`, this.view(tab)]] : []))),
      ...(active !== undefined && !active.draft ? { active: { hub: active.hub, sessionId: active.sessionId } } : {}),
      ...(hub !== undefined ? { hub } : {}),
    };
  }

  /** At most one save per VIEW_SAVE_MS. */
  private scheduleViewSave(): void {
    if (this.viewStore === undefined || this.viewSave !== undefined) {
      return; // nowhere to keep it, or a save is coming
    } else {
      this.viewSave = this.clock.setTimeout(() => {
        this.viewSave = undefined;
        void this.saveViews();
      }, VIEW_SAVE_MS);
    }
  }

  /** Keeps the window's state now (on quitting). */
  async saveViews(): Promise<void> {
    if (this.viewSave !== undefined) {
      this.clock.clearTimeout(this.viewSave);
      this.viewSave = undefined;
    } else {
      // no save pending
    }
    await this.viewStore?.save(this.windowState()).catch((error: unknown) => this.notify("warning", `the window's state was not kept: ${error instanceof Error ? error.message : String(error)}`));
  }

  /**
   * The window as it was: the tabs' views, the active tab and the hub. Call once the hubs are
   * connected, before the UI starts.
   */
  async restoreViews(): Promise<void> {
    const state = await this.viewStore?.load().catch(() => undefined);
    if (state === undefined) {
      return; // a first start, or nothing kept
    } else {
      for (const [key, view] of Object.entries(state.tabs)) {
        this.views.set(key, { ...DEFAULT_VIEW, ...view });
      }
      // the session shown, if its tab is still there; else what the start shows on the hub left (showStart)
      const active = state.active;
      const kept = active !== undefined ? this.tabs().find((tab) => sameTab(tab, active)) : undefined;
      if (kept !== undefined) {
        this.show({ kind: "session", key: { hub: kept.hub, sessionId: kept.sessionId } });
      } else if (state.hub !== undefined && this.client.hubs.has(state.hub)) {
        this.restoredHub = state.hub;
      } else {
        // the tab and the hub are gone: the start shows the home hub's
      }
      this.client.changed();
    }
  }

  /** The index of the session shown among all tabs; undefined while the window shows no session. */
  get active(): number | undefined {
    const tab = this.activeTab();
    return tab !== undefined ? tab.index : undefined;
  }

  /** The hub of what the window shows: the session's, or the choice's. */
  private shownHub(): string | undefined {
    const shown = this.shown;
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
  hub(): string | undefined {
    const home = this.client.home;
    return this.shownHub() ?? this.restoredHub ?? (home !== undefined && this.client.connections.has(home) ? home : [...this.client.connections.keys()][0]);
  }

  /** Shows a session or a folder's choice: the one way what the window shows changes. */
  private show(next: Shown): void {
    this.shown = next;
    this.restoredHub = undefined;
    if (next.kind === "session") {
      this.client.log.info("shown_changed", { shown: "session", hub: next.key.hub, session: next.key.sessionId });
    } else {
      this.client.log.info("shown_changed", { shown: "choice", hub: next.choice.hub, ...(next.back !== undefined ? { back: next.back.sessionId } : {}) });
    }
  }

  /**
   * What a window shows as it starts (the UIs call it once): the session it shows, followed again;
   * else the first session of its hub; else the choice of a new session's folder there.
   */
  async showStart(): Promise<void> {
    const shown = this.shown;
    const tabs = this.tabs();
    if (shown?.kind === "session") {
      const tab = tabs.find((candidate) => sameTab(candidate, shown.key));
      if (tab !== undefined) {
        await this.activate(tab.index);
      } else {
        this.showNeighbourOf(shown.key);
      }
    } else if (shown?.kind === "choice") {
      // the choice of a folder is shown already
    } else {
      const hub = this.hub();
      const online = hub !== undefined && this.client.connections.has(hub);
      const first = tabs.find((tab) => tab.hub === hub);
      if (first !== undefined) {
        await this.activate(first.index);
      } else if (online) {
        this.openNewSession(hub);
      } else if (tabs[0] !== undefined) {
        // its hub offline: another hub's session
        await this.activate(tabs[0].index);
      } else {
        // no session and no hub online: nothing to show until one connects
      }
    }
  }

  /**
   * The session shown is gone from the tabs (closed here or in another window, removed by its hub):
   * its neighbour on the same hub shows, at the place it had; without one, the choice of a new
   * session's folder there.
   */
  private showNeighbourOf(gone: TabKey): void {
    const tabs = this.tabs();
    const left = tabs.filter((tab) => tab.hub === gone.hub);
    // its hub offline and without tabs: another hub's first session, if any
    const next = left[Math.min(this.shownPlace, left.length - 1)] ?? (this.client.connections.has(gone.hub) ? undefined : tabs[0]);
    this.client.log.info("shown_gone", { hub: gone.hub, session: gone.sessionId, ...(next !== undefined ? { next: next.sessionId } : {}) });
    if (next !== undefined) {
      // shown at once (what is typed from now on is its); its agent followed meanwhile
      this.show({ kind: "session", key: { hub: next.hub, sessionId: next.sessionId } });
      void this.activate(next.index).catch((error: unknown) => this.notify("error", error instanceof Error ? error.message : String(error)));
    } else if (this.client.connections.has(gone.hub)) {
      this.openNewSession(gone.hub);
    } else {
      // no session anywhere and its hub offline: nothing to show until a hub connects (showStart)
      this.shown = undefined;
      this.client.changed();
    }
  }

  /**
   * Keeps what is shown true as the tabs change: the shown session's place among its hub's tabs, or
   * (it went) its neighbour; a choice whose session to go back to went goes back to none.
   */
  private followShown(): void {
    const shown = this.shown;
    if (shown?.kind === "session") {
      const place = this.tabs()
        .filter((tab) => tab.hub === shown.key.hub)
        .findIndex((tab) => sameTab(tab, shown.key));
      if (place >= 0) {
        this.shownPlace = place;
      } else {
        this.showNeighbourOf(shown.key);
      }
    } else if (shown?.kind === "choice" && shown.back !== undefined && !this.tabs().some((tab) => shown.back !== undefined && sameTab(tab, shown.back))) {
      this.shown = { kind: "choice", choice: shown.choice };
    } else {
      // a choice (its way back still there), or nothing shown yet
    }
  }

  /** The chosen hub's tabs, each with its index among all. */
  hubTabs(): Tab[] {
    const node = this.hub();
    return this.tabs().filter((tab) => tab.hub === node);
  }

  /** The hubs block: this client's own hub first, then the others it reaches; one glyph each. */
  hubs(): HubRow[] {
    const home = this.client.home;
    const names = [...new Set([...(home !== undefined ? [home] : []), ...this.client.connections.keys(), ...this.client.hubs.keys()])];
    return names.map((name) => {
      const agents = [...this.client.agents.values()].filter((agent) => agent.hub === name);
      const state = this.client.hubs.get(name)?.state;
      const glyph = state === "connecting"
        ? "◌"
        : state === "offline" || !this.client.connections.has(name)
        ? "⊘"
        : agents.some((agent) => agent.summary.waiting > 0 || agent.summary.status === "waiting")
          ? "◆"
          : agents.some((agent) => agent.summary.status === "running")
            ? "●"
            : "";
      return { name, label: name === home && this.holdsHome() ? "inprocess" : name, glyph };
    });
  }

  /** Chooses a hub in the strip: its last active tab opens again, or choosing a folder for a new session there. */
  async chooseHub(hub: string): Promise<void> {
    if (!this.client.connections.has(hub)) {
      this.notify("warning", hubUnavailable(hub, this.client.hubs.get(hub)));
    } else {
      const tabs = this.tabs();
      const last = this.lastActive.get(hub);
      const index = tabs.findIndex((tab) => tab.hub === hub && (last === undefined || tab.sessionId === last));
      const fallback = tabs.findIndex((tab) => tab.hub === hub);
      if (index >= 0 || fallback >= 0) {
        await this.gotoTab(index >= 0 ? index : fallback);
      } else {
        this.openNewSession(hub);
      }
    }
  }

  /**
   * The next or previous hub in the strip's order, round, the offline ones skipped: chosen as a click
   * chooses it (its last session opens).
   */
  async chooseHubBy(delta: -1 | 1): Promise<void> {
    const hubs = this.hubs().map((row) => row.name);
    const at = hubs.indexOf(this.hub() ?? "");
    const online = (hub: string): boolean => this.client.connections.has(hub);
    const next = Array.from({ length: Math.max(0, hubs.length - 1) }, (_, step) => hubs[(Math.max(0, at) + delta * (step + 1) + hubs.length * hubs.length) % hubs.length]).find(
      (hub): hub is string => hub !== undefined && online(hub),
    );
    if (next !== undefined) {
      await this.chooseHub(next);
    } else {
      this.notify("info", "no other hub online");
    }
  }

  /** `+ add` in the hubs block: another hub's address, then the one-time code made there (harness hub device add). */
  pairHub(): void {
    const addHub = this.addHub;
    if (addHub === undefined) {
      this.notify("warning", "this client adds hubs elsewhere (its pairing screen)");
    } else {
      this.openPicker({
        id: "add-hub",
        title: "Add a hub: its address (wss://…)",
        items: [],
        custom: "the hub's address",
        choose: (url) =>
          this.openPicker({
            id: "add-hub-code",
            title: `Pairing code for ${url} (harness hub device add on the hub)`,
            items: [],
            custom: "the one-time code",
            choose: (code) => addHub(url, code),
          }),
      });
    }
  }

  /** Choosing where a new session starts on a hub, in the chat zone (new-session.ts). */
  openNewSession(node: string): void {
    // the new session's tab takes the choice's place at once (activate); its agent starts in it
    this.openFolderChoice(node, undefined, async (path) => {
      await this.newTab(node, path);
    });
  }

  /** /fork: a copy of the active session, in a folder chosen as a new session's is. */
  private forkActive(): void {
    const tab = this.activeTab();
    const file = tab?.agent?.sessionFile ?? tab?.sessionFile;
    const model = tab?.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : undefined;
    if (tab === undefined) {
      this.notify("warning", "no session to fork");
    } else if (file === undefined || file === "" || (model !== undefined && !talked(model))) {
      this.notify("warning", "nothing to fork: the session has no message yet");
    } else if (model?.running === true) {
      this.notify("warning", "the session is working: fork it when it is idle");
    } else {
      this.openForkChoice(tab, file, undefined);
    }
  }

  /**
   * Choosing the folder a session is forked into: the choice of a new session's folder under its own
   * heading — /fork's copy, browsing the session's own folder first, or (`gone`) that the session's
   * folder is gone and it goes on only forked, in its tab's place.
   */
  private openForkChoice(tab: Tab, file: string, gone: string | undefined): void {
    if (gone !== undefined) {
      this.openFolderChoice(tab.hub, `${gone} is gone: fork ${tab.title} into`, async (path) => {
        await this.forkInto(tab, file, path, "replace");
      });
    } else {
      this.openFolderChoice(
        tab.hub,
        `Copy ${tab.title} to`,
        async (path) => {
          await this.forkInto(tab, file, path, "copy");
        },
        tab.cwd,
      );
    }
  }

  /**
   * A session forked into `cwd` on its hub (session_fork: the library's fork, as `pi --fork`), its
   * agent started on it. `copy` (/fork): the fork, named `‹name› fork`, is a new tab right after the
   * original, which stays as it is with its draft. `replace` (its folder gone): the fork takes the
   * original's place among the tabs with its draft; the original stays on its hub, out of the tabs.
   */
  private async forkInto(tab: Tab, file: string, cwd: string, mode: "copy" | "replace"): Promise<void> {
    const fork = await this.client.connection(tab.hub).request("session_fork", { sessionFile: file, cwd });
    const record: TabRecord = { hub: tab.hub, sessionId: fork.sessionId, sessionFile: fork.sessionFile, cwd: fork.cwd };
    this.client.log.info("session_forked", { hub: tab.hub, from: tab.sessionId, session: fork.sessionId, cwd: fork.cwd, mode });
    switch (mode) {
      case "copy": {
        this.client.changeTabs(tab.hub, { kind: "open", tab: tabRef(record), after: tab.sessionId });
        await this.activate(this.tabIndex(record));
        await this.agentFor(record, "wait");
        const agent = this.tabs().find((candidate) => sameTab(candidate, record))?.agent;
        if (agent !== undefined) {
          await this.applySessionName({ node: tab.hub, agent: agent.id, text: `${tab.title} fork` });
        } else {
          // its agent did not start: agentFor told why; the copy keeps the original's name
        }
        break;
      }
      case "replace": {
        const draft = this.draftText(tab);
        if (tab.draft) {
          this.drafts = this.drafts.filter((candidate) => !sameTab(candidate, tab));
        } else {
          // a shared tab: replaced in the workspace below
        }
        this.draftSync.forget(tab);
        if (tab.draft) {
          this.client.changeTabs(tab.hub, { kind: "open", tab: tabRef(record) }); // a window's own: the fork joins at the end
        } else {
          this.client.changeTabs(tab.hub, { kind: "replace", sessionId: tab.sessionId, tab: tabRef(record) });
        }
        if (draft !== "") {
          const workspace = await this.client.connection(tab.hub).request("workspace_draft_set", { tab: { sessionId: record.sessionId, sessionFile: fork.sessionFile, cwd: fork.cwd }, text: draft, base: "", keep: true });
          this.client.applyWorkspace(tab.hub, workspace);
        } else {
          // nothing typed to carry over
        }
        await this.activate(this.tabIndex(record));
        await this.agentFor(record, "wait");
        break;
      }
      default:
        throw new Error(`unknown fork mode: ${String(mode satisfies never)}`);
    }
  }

  /**
   * A folder chosen on a hub, in the chat zone (new-session.ts): for a new session, or a fork;
   * `from`: browsing starts in that folder (a fork's: its session's), else among the recent ones.
   */
  private openFolderChoice(node: string, heading: string | undefined, create: (path: string) => Promise<void>, from?: string): void {
    const choice = new NewSession(node, {
      ...(heading !== undefined ? { heading } : {}),
      ...(from !== undefined ? { from } : {}),
      list: (path, hidden) =>
        this.client
          .connection(node)
          .request("dirs_list", { path, hidden })
          .catch((error: unknown) => {
            if (error instanceof RequestError && error.code === "forbidden") {
              return "denied" as const;
            } else {
              throw error;
            }
          }),
      sessions: () => this.client.sessions(node),
      create,
      cancel: () => {
        const shown = this.shown;
        const back = shown?.kind === "choice" && shown.choice === choice ? shown.back : undefined;
        // the session it was opened from; without one (the window started on it), a session of its
        // hub there is now
        const tab = back !== undefined ? this.tabs().find((candidate) => sameTab(candidate, back)) : this.tabs().find((candidate) => candidate.hub === choice.hub);
        if (tab !== undefined) {
          void this.activate(tab.index).catch((error: unknown) => this.notify("error", error instanceof Error ? error.message : String(error)));
        } else {
          // no session to go back to: the choice stays, the window has nothing else to show
        }
      },
      changed: () => this.client.changed(),
      now: () => this.clock.now(),
      failed: (message) => this.notify("error", message),
    });
    // back to the session shown, or to the one the choice shown went back to
    const shown = this.shown;
    const back = shown?.kind === "session" ? shown.key : shown?.back;
    this.show({ kind: "choice", choice, ...(back !== undefined ? { back } : {}) });
    this.client.changed();
    void choice.start();
  }

  /* ----- the screen ----- */

  /** Everything a UI draws, for a screen `width` columns wide and the editor's current text. */
  /**
   * The mode the editor shows for `text`: the run's while the active session runs, else what the
   * text asks for (a leading `!` asks for BUILD). UIs call it as the text changes.
   */
  editorMode(text: string): RunMode {
    const tab = this.activeTab();
    const agent = tab?.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : undefined;
    return agent?.running === true ? agent.state.mode : modeOfText(text).mode;
  }

  /** The tick that draws the screen again while something on it goes by time (CLOCK_TICK_MS). */
  private tick: unknown;

  private tickWhile(ticking: boolean): void {
    if (ticking && this.tick === undefined) {
      this.tick = this.clock.setTimeout(() => {
        this.tick = undefined;
        this.client.changed();
      }, CLOCK_TICK_MS);
    } else {
      // ticking already (the screen drawn at the tick asks for the next), or nothing goes by time
    }
  }

  screen(width: number, editor: { mode: RunMode }): Screen {
    const tab = this.activeTab();
    // a tab whose agent is not up yet shows what was read from its file
    const agent = tab?.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : tab !== undefined ? this.client.storedModel(tab.hub, tab.sessionFile) : undefined;
    if (tab?.agent !== undefined && agent === undefined && tab.unavailable === undefined) {
      // the active tab's agent became known (another client opened it, the hub reported it): follow it
      void this.client.follow(tab.hub, tab.agent.id).catch((error: unknown) => this.notify("error", error instanceof Error ? error.message : String(error)));
    } else {
      // followed already, or nothing to follow
    }
    const items = tab !== undefined ? this.items(tab, agent?.state) : [];
    // what goes by time (a run, a tool, a task) moves on by itself: the screen is drawn again a tick later
    this.tickWhile(agent?.running === true || (agent?.state.tasks ?? []).some((task) => task.endedAt === undefined));
    const selected = tab !== undefined ? this.selectedItem(tab) : "session";
    // a folder's choice shown: no session is (tab is undefined), nothing of one is drawn
    const shown = this.shown;
    const choice = shown?.kind === "choice" ? shown.choice : undefined;
    const main: MainZone = choice !== undefined ? { kind: "newSession", choice } : this.mainZone(selected, agent, tab);
    const footerHub = tab?.hub ?? choice?.hub ?? "";
    const owner = main.kind === "task" && tab?.agent !== undefined ? taskOwner(main.taskId, tab.agent.id, agent?.state.tasks ?? []) : undefined;
    this.followTask(main.kind === "task" && tab !== undefined && owner !== undefined ? { key: taskKey(tab, main.taskId), hub: tab.hub, agentId: owner.agentId, taskId: owner.taskId } : undefined);
    const asking = tab?.agent !== undefined ? this.asking(tab.hub, tab.agent.id, agent) : undefined;
    const request = asking?.request;
    const inline = agent?.components.filter((component) => !component.overlay).at(-1);
    const componentOverlay = agent?.components.filter((component) => component.overlay).at(-1);
    const dialog = this.hubDialog;
    const searching = this.searchOf(tab, agent);
    const keys = this.keysDialog;
    const editorZone: EditorZone =
      keys !== undefined
        ? { kind: "keys", dialog: keys }
        : dialog !== undefined
        ? { kind: "hub", dialog }
        : searching !== undefined
        ? { kind: "search", search: searching.zone }
        : this.picker !== undefined
        ? { kind: "picker", picker: this.picker }
        : choice !== undefined
          ? { kind: "hint", hints: NEW_SESSION_HINTS }
          : request !== undefined
          ? { kind: "interaction", request, ...(asking?.from !== undefined ? { from: asking.from } : {}) }
          : inline !== undefined
            ? { kind: "component", component: inline }
            : main.kind === "task"
            ? { kind: "none" }
            : { kind: "editor", mode: agent?.running === true ? agent.state.mode : editor.mode };
    // a command's view is its output alone: nothing of the chat under it
    const bare = editorZone.kind === "none";
    const queue = bare ? undefined : agent?.session?.queue;
    const nodeTabs = this.hubTabs();
    return {
      strips: { left: width >= LEFT_STRIP_MIN },
      hubs: this.hubs(),
      hub: this.hub(),
      tabs: nodeTabs,
      active: choice !== undefined ? -1 : nodeTabs.findIndex((candidate) => tab !== undefined && sameTab(candidate, tab)),
      newSession: choice?.hub,
      tab,
      agent,
      items,
      selected,
      zones: {
        main,
        aboveEditor: {
          queue: [...(queue?.steering ?? []).map((text) => ({ kind: "steer" as const, text })), ...(queue?.followUp ?? []).map((text) => ({ kind: "next" as const, text }))],
          queueHint: `${this.keymap().hint("queue.edit")} edit`,
          running: !bare && agent?.running === true ? runningLabel(agent.state.mode) : undefined,
          changed: !bare && agent !== undefined ? changedLine(agent.state) : undefined,
          status: bare ? [] : this.statusLines(this.tabs(), tab, agent),
          widgets: bare ? [] : Object.values(agent?.widgets ?? {}).flat(),
        },
        editor: editorZone,
        footer: bare ? undefined : { hub: footerHub, account: footerHub !== "" ? this.client.account(footerHub) : undefined, agent, menuKey: this.keymap().hint("panel.toggle") },
        extensionStatus: !bare && Object.values(agent?.status ?? {}).length > 0 ? Object.values(agent?.status ?? {}).join(" · ") : undefined,
        overlays: this.overlays.filter((overlay) => (overlay === "tabs" ? width < LEFT_STRIP_MIN : true)),
        componentOverlay,
      },
      image: this.shownImage,
      input:
        this.shownImage !== undefined
          ? "image"
          : editorZone.kind === "picker"
          ? "picker"
          : editorZone.kind === "hint"
            ? "newSession"
            : editorZone.kind === "keys"
            ? "keys"
            : componentOverlay !== undefined || editorZone.kind === "component"
            ? "component"
            : editorZone.kind === "interaction" || editorZone.kind === "hub"
            ? "dialog"
            : this.searchState !== undefined
              ? "search"
              : main.kind === "task"
                ? "task"
                : main.kind === "subagent"
                  ? "subagent"
                  : "editor",
      toolsExpanded: tab !== undefined ? this.view(tab).expanded : false,
      view: tab !== undefined ? this.view(tab) : undefined,
      prefill: this.prefillOf(agent),
      openUrl: this.takeLinks(agent),
      relays: this.callbacks.list(),
      terminal: this.shownTerminal(tab),
      search: searching?.view,
      reveal: this.revealing,
      restore: this.restored,
    };
  }

  /**
   * A link this window opens in the operator's browser — a session's, a sign-in step's, one clicked
   * in a transcript or a component — for the active session: a sign-in's way back to its hub on
   * another machine starts being passed on (callback-relays.ts).
   */
  openingLink(url: string): void {
    this.callbacks.linkOpened(url, this.activeTab()?.hub);
  }

  /** A browser's request on a way back's port, passed on to the sign-in's hub. */
  relay(key: string, target: string): Promise<CallbackResponse> {
    return this.callbacks.relay(key, target);
  }

  /** A way back's port is busy on this machine: the sign-in takes the pasted address. */
  relayBusy(key: string): void {
    this.callbacks.busy(key);
  }

  /** The `seq` of each followed session's link the window has taken (AgentModel.openUrl). */
  private readonly linksTaken = new WeakMap<AgentModel, number>();
  /** The last link the window gives its UI to open, and how many it gave (its key). */
  private link: { key: string; url: string } | undefined;
  private links = 0;

  /**
   * Each link a followed session asked to open is taken once by the window: the shown session's
   * becomes the window's link to open (a new key); one of a session not shown is only marked taken
   * (it stays in that session's notice) — a switch between sessions never opens a link again.
   */
  private takeLinks(shown: AgentModel | undefined): { key: string; url: string } | undefined {
    for (const model of this.client.full.values()) {
      const link = model.openUrl;
      if (link === undefined || this.linksTaken.get(model) === link.seq) {
        // no link, or taken already
      } else {
        this.linksTaken.set(model, link.seq);
        if (model === shown) {
          this.links += 1;
          this.link = { key: String(this.links), url: link.url };
        } else {
          // a session not shown: its notice tells the link
        }
      }
    }
    return this.link;
  }

  private terminalShown: TerminalModel | undefined;

  /** The active tab's terminal when it is shown; the one shown before (another tab's, a hidden one) stops coming here. */
  private shownTerminal(tab: Tab | undefined): TerminalModel | undefined {
    const editing = tab !== undefined && this.editing.has(`${tab.hub}/${tab.sessionId}`);
    const shown =
      tab === undefined || tab.unavailable !== undefined
        ? undefined
        : editing
          ? this.client.promptEditor(tab.hub, tab.sessionId, tab.cwd, () => this.draftText(tab))
          : this.view(tab).terminal === true
            ? this.client.terminal(tab.hub, tab.sessionId, tab.cwd)
            : undefined;
    if (shown !== this.terminalShown) {
      this.terminalShown?.detach();
      this.terminalShown = shown;
    } else {
      // the same
    }
    return shown;
  }

  /** The latest text for the editor: the workbench's own, or a newer one of the agent. */
  private prefillOf(agent: AgentModel | undefined): Screen["prefill"] {
    if (agent !== undefined && agent.editorText !== undefined && agent.editorTextSeq !== this.agentPrefillSeen.get(agent)) {
      this.agentPrefillSeen.set(agent, agent.editorTextSeq);
      this.setEditorText(agent.editorText);
    } else {
      // nothing new from the agent
    }
    return this.prefill;
  }

  /**
   * A command of the client itself (`/new`, `/model`, `/bash …`): run here, in every UI the same;
   * false when the text is not one (it goes to the agent, whose own commands it may be). `quit` is
   * the UI's own.
   */
  async clientCommand(text: string, quit: () => void): Promise<boolean> {
    // a command that fails is told in the window (as an action's failure): the window goes on
    try {
      return await this.runClientCommand(text, quit);
    } catch (error) {
      this.client.log.warn("command_failed", { command: text.trim().split(/\s+/)[0], error: error instanceof Error ? error.message : String(error) });
      this.notify("error", error instanceof Error ? error.message : String(error));
      return true;
    }
  }

  private async runClientCommand(text: string, quit: () => void): Promise<boolean> {
    const [command = ""] = text.trim().split(/\s+/);
    const rest = text.trim().slice(command.length).trim();
    switch (command) {
      case "/new":
        await this.act("tabs.new");
        return true;
      case "/open":
      case "/resume":
        await this.act("tabs.open");
        return true;
      case "/help":
        await this.act("help.open");
        return true;
      case "/quit":
      case "/exit":
        quit();
        return true;
      case "/model":
        await this.act("model.select");
        return true;
      case "/login":
        await this.loginPicker();
        return true;
      case "/logout":
        if (rest === "") {
          this.notify("warning", "/logout <provider>");
        } else {
          await this.logout(rest);
        }
        return true;
      case "/hub":
        this.openHubDialog(rest !== "" ? rest : undefined);
        return true;
      case "/tree":
        await this.treePicker();
        return true;
      case "/fork":
        this.forkActive();
        return true;
      case "/settings":
        await this.settingsPicker();
        return true;
      case "/cfg:keys":
        this.openKeysDialog();
        return true;
      case "/browser":
        await this.openBrowser();
        return true;
      case "/export":
        await this.exportSession(rest === "" ? undefined : rest);
        return true;
      case "/bash":
      case "/bash-quiet":
        // the operator's own command on the session's machine; "-quiet" keeps it out of the model's context
        if (rest === "") {
          this.notify("warning", `${command} <command>`);
        } else {
          await this.operatorBash(rest, command === "/bash-quiet");
        }
        return true;
      default:
        return false;
    }
  }

  /** The session as an HTML page (pi's export), written on its hub; the app downloads it. */
  private async exportSession(outputPath: string | undefined): Promise<void> {
    const tab = this.activeTab();
    if (tab?.agent === undefined) {
      this.notify("warning", "no session to export");
    } else {
      try {
        const { path } = await this.client.connection(tab.hub).call<{ path: string }>(tab.agent.id, { type: "export_html", ...(outputPath !== undefined ? { outputPath } : {}) });
        if (this.offerFile !== undefined) {
          this.offerFile(tab.hub, path);
        } else {
          this.notify("info", `exported to ${path}${tab.hub !== this.client.home ? ` on ${tab.hub}` : ""}`);
        }
      } catch (error) {
        this.notify("error", `export: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** Completions of `/commands`: the client's own and the active session's (its extensions', skills', prompts'). */
  async commands(): Promise<{ name: string; description?: string }[]> {
    const tab = this.activeTab();
    const own = CLIENT_COMMANDS;
    if (tab?.agent === undefined) {
      return own;
    } else {
      const { commands } = await this.client.connection(tab.hub).call<{ commands: { name: string; description?: string }[] }>(tab.agent.id, { type: "get_commands" });
      return [...own, ...commands];
    }
  }

  /**
   * Where the chat's completion gets its offers (input/completion.ts): the active session's commands,
   * and paths from its hub (in the session's directory), whatever machine this client is on.
   */
  completionSource(): CompletionSource {
    // each ask counted while it is answered: the completion's own completion point (tests wait for it)
    const counted = async <T>(asked: Promise<T>): Promise<T> => {
      this.completionsAsked += 1;
      try {
        return await asked;
      } finally {
        this.completionsAsked -= 1;
      }
    };
    return {
      commands: () => counted(this.commands()),
      files: (prefix) =>
        counted(
          (async () => {
            const tab = this.activeTab();
            if (tab?.agent === undefined) {
              return []; // no session to complete in
            } else {
              return (await this.client.connection(tab.hub).call<{ items: string[] }>(tab.agent.id, { type: "harness_complete", kind: "file", prefix }).catch(() => ({ items: [] }))).items;
            }
          })(),
        ),
    };
  }

  /** The completion's asks not answered yet (the session's commands, its hub's paths). */
  private completionsAsked = 0;

  /** Whether every ask of the chat's completion has its answer: what it offers is known (its UI draws it next). */
  completionsAnswered(): boolean {
    return this.completionsAsked === 0;
  }

  /** Puts text into the editor of every UI drawing this workbench. */
  setEditorText(text: string): void {
    this.prefillCounter += 1;
    this.prefill = { key: String(this.prefillCounter), text };
    this.client.changed();
  }

  /**
   * Settings as a list in the editor's place: the theme (the user's UI settings, shared by their
   * clients) and the session's queue behavior (pi's, on the session's hub). Context is
   * magic-context's: no compaction to switch.
   */
  async settingsPicker(): Promise<void> {
    const tab = this.activeTab();
    const api = tab !== undefined ? this.client.connections.get(tab.hub) : undefined;
    const agentId = tab?.agent?.id;
    const state =
      api !== undefined && agentId !== undefined
        ? await api.call<{ steeringMode: string; followUpMode: string }>(agentId, { type: "get_state" })
        : undefined;
    const theme = uiTheme(this.client.ui.values);
    const toggle = (mode: string): string => (mode === "all" ? "one-at-a-time" : "all");
    const own = this.uiSettings();
    const items: PickerItem[] = [
      { value: "theme", label: `theme: ${theme}`, description: "this client" },
      { value: "keys", label: "keys…", description: "this client's keys for the actions (/cfg:keys)" },
      ...own.map((setting) => ({ value: `ui:${setting.value}`, label: setting.label, ...(setting.description !== undefined ? { description: setting.description } : {}) })),
      ...(state !== undefined
        ? [
            { value: "steering", label: `steering messages: ${state.steeringMode}`, description: "delivered while the model works" },
            { value: "followUp", label: `follow-up messages: ${state.followUpMode}`, description: "delivered when the run ends" },
          ]
        : []),
    ];
    this.openPicker({
      id: "settings",
      title: "Settings",
      items,
      choose: async (value) => {
        if (value === "keys") {
          this.openKeysDialog();
        } else if (value === "theme") {
          this.openPicker({
            id: "theme",
            title: "Theme",
            items: this.themes().map((name) => ({ value: name, label: name })),
            choose: (name) => this.client.ui.set("ui.theme", name),
          });
        } else if (value.startsWith("ui:")) {
          await own.find((setting) => `ui:${setting.value}` === value)?.choose();
        } else if (api === undefined || agentId === undefined || state === undefined) {
          this.notify("warning", "no session");
        } else if (value === "steering") {
          await api.call(agentId, { type: "set_steering_mode", mode: toggle(state.steeringMode) });
        } else {
          await api.call(agentId, { type: "set_follow_up_mode", mode: toggle(state.followUpMode) });
        }
      },
    });
  }

  /**
   * The session's tree (pi's /tree) as a list in the editor's place: choosing an entry moves the
   * session there; a user message comes back to the editor to edit and send again.
   */
  async treePicker(): Promise<void> {
    const tab = this.activeTab();
    if (tab?.agent === undefined) {
      this.notify("warning", "no session here");
    } else {
      const api = this.client.connection(tab.hub);
      const agentId = tab.agent.id;
      // the agent builds the rows (protocol/tree.ts): a long session's tree is too deep to send nested
      const { rows: tree } = await api.call<{ rows: TreeRow[] }>(agentId, { type: "harness_tree" });
      const rows: PickerItem[] = tree.map((row) => ({ value: row.id, label: `${"  ".repeat(row.depth)}${row.current ? "● " : ""}${row.line}`, description: row.label }));
      this.openPicker({
        id: "tree",
        title: "Session tree",
        items: rows,
        choose: async (entryId) => {
          const result = await api.call<{ editorText?: string; cancelled: boolean }>(agentId, { type: "harness_navigate", entryId });
          if (result.editorText !== undefined) {
            this.setEditorText(result.editorText);
          } else {
            // moved to an answer: nothing to edit
          }
        },
      });
    }
  }

  private mainZone(selected: string, agent: AgentModel | undefined, tab: Tab | undefined): MainZone {
    if (selected === "session" || agent === undefined || tab === undefined) {
      return { kind: "transcript" };
    } else {
      const [own, of] = selected.split("/");
      const parent = of !== undefined ? agent.state.tasks.find((candidate) => candidate.id === own) : undefined;
      // a subagent's own task (`t7/t1`), or the session's
      const task = of !== undefined ? (parent?.kind === "subagent" ? parent.facts.tasks?.find((candidate) => candidate.id === of) : undefined) : agent.state.tasks.find((candidate) => candidate.id === selected);
      if (task?.kind === "subagent") {
        const childId = task.facts.agentId;
        const child = childId !== undefined ? this.client.agents.get(agentKey(tab.hub, childId)) : undefined;
        if (child !== undefined && !this.client.full.has(agentKey(tab.hub, child.id))) {
          void this.client.follow(tab.hub, child.id).catch(() => undefined);
        } else {
          // followed already, or its agent is gone
        }
        const transcript = child !== undefined ? this.client.full.get(agentKey(tab.hub, child.id)) : undefined;
        return { kind: "subagent", id: selected, subagent: task, agent: transcript };
      } else {
        return { kind: "task", taskId: selected, task, heading: task !== undefined ? taskHeading(task, this.clock.now()) : undefined, output: this.taskOutputs.get(taskKey(tab, selected))?.shown ?? "" };
      }
    }
  }

  /** The agents of a session's subagents on its hub. */
  private descendants(node: string, agentId: string): HubAgent[] {
    return [...this.client.agents.values()].filter((candidate) => candidate.hub === node && candidate.parent === agentId);
  }

  /**
   * The interaction the session waits on: its own first, then its subagents' (followed in full while
   * they ask, so their requests are known).
   */
  private asking(node: string, agentId: string, agent: AgentModel | undefined): { request: InteractionRequest; from?: string } | undefined {
    const own = agent?.interactions[0];
    if (own !== undefined) {
      return { request: own };
    } else {
      for (const child of this.descendants(node, agentId)) {
        const key = agentKey(node, child.id);
        if (child.summary.waiting > 0 && !this.client.full.has(key)) {
          void this.client.follow(node, child.id).catch(() => undefined);
        } else {
          // not asking, or followed already
        }
        const request = this.client.full.get(key)?.interactions[0];
        if (request !== undefined) {
          return { request, from: child.subagent !== undefined ? `@${child.subagent.name}` : "subagent" };
        } else {
          // this one does not ask
        }
      }
      return undefined;
    }
  }

  private statusLines(tabs: Tab[], tab: Tab | undefined, agent: AgentModel | undefined): StatusLine[] {
    const now = this.clock.now();
    const lines: StatusLine[] = [];
    const notice = [this.notice, ...(agent?.notices.slice(-1) ?? [])].filter((candidate) => candidate !== undefined && now - candidate.at < NOTICE_MS).sort((a, b) => (b?.at ?? 0) - (a?.at ?? 0))[0];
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
    } else if (tab !== undefined && tab.agent === undefined && this.starting.has(`${tab.hub}/${tab.sessionId}`)) {
      lines.push({ level: "info", text: "starting…" }); // shown from its file meanwhile
    } else {
      // available, its agent up
    }
    const waiting = tabs.filter((candidate) => !this.isShown(candidate) && candidate.glyph === "◆").length;
    if (waiting > 0) {
      lines.push({ level: "warning", text: `◆ ${waiting} other session${waiting > 1 ? "s" : ""} waiting for you` });
    } else {
      // nobody else waits
    }
    return [...lines, ...this.updateLines()];
  }

  /**
   * What is new for the window's bundle and for each hub's: told over the field as long as it is so
   * (no dismissing it: a restart or an update ends it). Another bundle installed first: the running
   * process is the old one until it starts again.
   */
  private updateLines(): StatusLine[] {
    const told = (news: BundleNews | undefined, whose: string, restart: string): StatusLine[] =>
      news === undefined
        ? []
        : news.installed
          ? [{ level: "warning", text: `${whose} runs an older harness than the one installed: ${restart}` }]
          : news.commits > 0
            ? [{ level: "info", text: `${whose}: ${news.commits} new commit${news.commits === 1 ? "" : "s"} of harness — ${this.keymap().hint("panel.toggle")} → update` }]
            : [];
    // a hub not online: what it said last is not its news now; an update underway says how it goes instead
    const hubs = [...this.client.hubs].flatMap(([hub, { state }]): StatusLine[] => {
      const status = this.client.hubStatus(hub);
      const underway = status !== undefined ? updateStatusLine(hub, status, this.keymap().hint("panel.toggle")) : undefined;
      return state !== "online" || status === undefined ? [] : underway !== undefined ? [underway] : told(status.update, `hub ${hub}`, `${this.keymap().hint("panel.toggle")} → restart hub`);
    });
    return [...told(this.update?.news?.(), "this window", "start it again"), ...hubs];
  }

  /** The output of the task shown in the main area, refreshed while it is shown. */
  private followTask(target: TaskTarget | undefined): void {
    const shown = target !== undefined ? `${target.key}/${target.agentId}` : undefined;
    if (shown === this.taskShown) {
      return;
    } else {
      this.taskShown = shown;
      if (this.taskTimer !== undefined) {
        this.clock.clearTimeout(this.taskTimer);
        this.taskTimer = undefined;
      } else {
        // no task followed
      }
      if (target !== undefined) {
        void this.pollTask(target);
      } else {
        // the main area shows no task, or its session's agent is not up yet
      }
    }
  }

  private async pollTask(target: TaskTarget): Promise<void> {
    const shown = `${target.key}/${target.agentId}`;
    if (this.taskShown !== shown) {
      return;
    } else {
      try {
        // only what came since the last read: the cost of a long task's output does not grow
        const known = this.taskOutputs.get(target.key) ?? { text: "", shown: "", next: 0 };
        const output = await this.client.connection(target.hub).call<{ text: string; offset: number; next: number }>(target.agentId, { type: "harness_task_output", taskId: target.taskId, offset: known.next, limit: TASK_OUTPUT_KEPT });
        if (output.text !== "" || output.offset !== known.next) {
          // an offset past ours: what lay between is no longer kept, the text starts again there
          const text = (output.offset === known.next ? known.text : "") + output.text;
          const kept = text.length > TASK_OUTPUT_KEPT ? keptLines(text.slice(text.length - TASK_OUTPUT_KEPT)) : text;
          this.taskOutputs.set(target.key, { text: kept, shown: terminalText(kept), next: output.next });
          this.client.changed();
        } else {
          // nothing new
        }
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        this.taskOutputs.set(target.key, { text, shown: text, next: 0 });
      }
      if (this.taskShown === shown) {
        this.taskTimer = this.clock.setTimeout(() => void this.pollTask(target), TASK_OUTPUT_MS);
      } else {
        // the view moved on
      }
    }
  }

  /* ----- the session's search (search.ts) ----- */

  /** The active session's model, as the screen shows it. */
  private shownModel(): AgentModel | undefined {
    const tab = this.activeTab();
    return tab?.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : tab !== undefined ? this.client.storedModel(tab.hub, tab.sessionFile) : undefined;
  }

  private matchesOf(items: readonly TranscriptItem[], query: string): Matches {
    const cached = this.searchCache;
    if (cached !== undefined && cached.items === items && cached.query === query) {
      return cached.matches;
    } else {
      const matches = findMatches(items, matcherOf(query));
      this.searchCache = { items, query, matches };
      return matches;
    }
  }

  /** The search's dialog and what the transcript marks; undefined when no search is open on this tab. */
  private searchOf(tab: Tab | undefined, agent: AgentModel | undefined): { zone: SearchZone; view: SearchView } | undefined {
    const state = this.searchState;
    if (state === undefined || tab === undefined || !sameTab(state.tab, tab)) {
      return undefined;
    } else {
      const items = agent?.items ?? [];
      const matches = this.matchesOf(items, state.query);
      if (state.current !== undefined && !matches.counts.has(state.current)) {
        // the session changed under the search (another branch): it starts again where the view was
        state.current = matches.keys[startingMatch(items, matches.keys, anchorKey(state.origin))];
        state.center += 1;
      } else if (state.current === undefined && matches.keys.length > 0) {
        // the first match appeared (more of the session loaded)
        state.current = matches.keys[startingMatch(items, matches.keys, anchorKey(state.origin))];
        state.center += 1;
      } else {
        // the current match stands
      }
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

  /**
   * Opens the search on the active session, the view's place remembered (Esc returns there); the
   * last query is in its field.
   */
  openSearch(): void {
    const tab = this.activeTab();
    if (tab === undefined) {
      return; // no session to search
    } else {
      const origin = this.view(tab).scroll;
      this.searchState = { tab, query: "", current: undefined, origin, wrapped: false, center: 0 };
      this.setSearch(this.lastQuery);
      // the whole session is searched: what is not read yet is read now (loading ahead may be off)
      const shown = this.shownModel();
      const source = shown !== undefined ? this.client.sourceOf(shown) : undefined;
      void source?.load().catch((error: unknown) => this.notify("error", `the session's entries: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  /** The query of the last search, in the field when it opens again. */
  private lastQuery = "";

  /** The query typed: its first match is the nearest at or above where the view was. */
  setSearch(query: string): void {
    const state = this.searchState;
    if (state === undefined) {
      return; // no search open
    } else {
      const items = this.shownModel()?.items ?? [];
      const matches = this.matchesOf(items, query);
      const current = matches.keys[startingMatch(items, matches.keys, anchorKey(state.origin))];
      this.searchState = { ...state, query, current, wrapped: false, center: current !== state.current ? state.center + 1 : state.center };
      this.lastQuery = query;
      this.client.changed();
    }
  }

  /** To the next older (-1) or newer (+1) match, round at the ends. */
  stepSearch(direction: 1 | -1): void {
    const state = this.searchState;
    if (state === undefined) {
      return; // no search open
    } else {
      const keys = this.matchesOf(this.shownModel()?.items ?? [], state.query).keys;
      if (keys.length === 0) {
        return; // nothing to step to
      } else {
        const at = state.current !== undefined ? keys.indexOf(state.current) : keys.length;
        const next = at + direction;
        const wrapped = next < 0 || next >= keys.length;
        const index = ((next % keys.length) + keys.length) % keys.length;
        this.searchState = { ...state, current: keys[index], wrapped, center: state.center + 1 };
        this.client.changed();
      }
    }
  }

  /** Makes a matching block the current match (a click on it). */
  chooseMatch(key: string): void {
    const state = this.searchState;
    if (state === undefined || state.current === key) {
      return; // no search, or it is the current one
    } else {
      this.searchState = { ...state, current: key, wrapped: false, center: state.center + 1 };
      this.client.changed();
    }
  }

  /**
   * Closes the search. `stay` (Enter): the view stays at the match and its block stays open, as if
   * opened by hand. `back` (Esc): the blocks it opened close, the view goes back where it was.
   */
  endSearch(how: "stay" | "back"): void {
    const state = this.searchState;
    this.searchState = undefined;
    if (state === undefined) {
      return; // none open
    } else if (how === "stay") {
      const open = this.view(state.tab).open ?? [];
      if (state.current !== undefined && !open.includes(state.current)) {
        this.updateView(state.tab, { open: [...open, state.current] });
      } else {
        // nothing to keep open
      }
      this.client.changed();
    } else if (how === "back") {
      this.updateView(state.tab, { scroll: state.origin });
      this.restored += 1;
      this.client.changed();
    } else {
      throw new Error(`unknown way out of the search: ${String(how satisfies never)}`);
    }
  }

  notify(level: "info" | "warning" | "error", message: string): void {
    this.client.log.log(level === "warning" ? "warn" : level, "status", { message });
    this.notice = { level, message, at: this.clock.now() };
    this.client.changed();
  }

  /* ----- pickers and overlays ----- */

  /** Tab in a picker with scopes: the next scope's list. */
  nextPickerScope(): void {
    const picker = this.picker;
    if (picker?.scopes !== undefined && picker.scopes.length > 1) {
      // the lists as they are now: favorites starred meanwhile are there, unstarred ones gone
      const scopes = picker.rescope?.() ?? picker.scopes;
      const scope = ((picker.scope ?? 0) + 1) % scopes.length;
      this.picker = { ...picker, scopes, scope, items: scopes[scope]?.items ?? [] };
      this.client.changed();
    } else {
      // one list only
    }
  }

  /** ←/→ on a model list's row: its thinking level one step down or up, kept at once. */
  pickerThinking(value: string, delta: 1 | -1): void {
    if (this.picker?.models !== undefined) {
      this.picker.models
        .step(value, delta)
        .catch((error: unknown) => this.notify("error", `thinking level not kept: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => this.client.changed());
      this.client.changed();
    } else {
      // not a model list
    }
  }

  /** Space on a model list's row: into the favorites with its level, or out of them. */
  async pickerFavorite(value: string): Promise<void> {
    const models = this.picker?.models;
    if (models !== undefined) {
      try {
        await models.toggle(value);
      } catch (error) {
        this.notify("error", `favorites: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.client.changed();
    } else {
      // not a model list
    }
  }

  /** Ctrl+Space on a model list's row: the model, at its level, new sessions start with. */
  async pickerDefault(value: string): Promise<void> {
    const models = this.picker?.models;
    if (models !== undefined) {
      try {
        await models.makeDefault(value);
      } catch (error) {
        this.notify("error", `the default model: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.client.changed();
    } else {
      // not a model list
    }
  }

  openPicker(picker: Omit<Picker, "choose"> & { choose(value: string): Promise<void> | void }): void {
    this.picker = {
      ...picker,
      choose: async (value) => {
        this.picker = undefined;
        try {
          await picker.choose(value);
        } catch (error) {
          this.notify("error", error instanceof Error ? error.message : String(error));
        }
        this.client.changed();
      },
    };
    this.client.changed();
  }

  /** A question in the editor's place: `yes` runs `act`, Cancel (or Esc) leaves things as they are. */
  confirm(title: string, yes: string, act: () => Promise<void> | void): void {
    this.openPicker({
      id: "confirm",
      title,
      items: [
        { value: "yes", label: yes },
        { value: "cancel", label: "Cancel" },
      ],
      choose: (value) => (value === "yes" ? act() : undefined),
    });
  }

  closePicker(): void {
    this.picker = undefined;
    this.client.changed();
  }

  closeOverlay(kind: OverlayKind): void {
    if (this.overlays.includes(kind)) {
      this.overlays = this.overlays.filter((overlay) => overlay !== kind);
      this.overlayClosed(kind);
      this.client.changed();
    } else {
      // not open
    }
  }

  /** The panel closes with a name being typed: it applies now. */
  private overlayClosed(kind: OverlayKind): void {
    if (kind === "panel") {
      void this.commitSessionName();
    } else {
      // nothing pending in the strips
    }
  }

  toggleOverlay(kind: OverlayKind): void {
    if (this.overlays.includes(kind)) {
      this.overlayClosed(kind);
    } else {
      // opening
    }
    this.overlays = this.overlays.includes(kind) ? this.overlays.filter((overlay) => overlay !== kind) : [...this.overlays, kind];
    this.client.changed();
  }

  /** Shows a picture over the window: a dialog, Esc closes it (what runs goes on). */
  showImage(image: ShownImage): void {
    this.shownImage = image;
    this.client.changed();
  }

  closeImage(): void {
    if (this.shownImage !== undefined) {
      this.shownImage = undefined;
      this.client.changed();
    } else {
      // none shown
    }
  }

  /** Esc: the picture shown, the search, the topmost overlay, then the picker, close first. */
  dismiss(): boolean {
    if (this.shownImage !== undefined) {
      this.closeImage();
      return true;
    } else if (this.searchState !== undefined) {
      this.endSearch("back");
      return true;
    } else if (this.overlays.length > 0) {
      this.overlays = this.overlays.slice(0, -1);
      this.client.changed();
      return true;
    } else if (this.picker !== undefined) {
      this.closePicker();
      return true;
    } else if (this.hubDialog !== undefined) {
      this.hubDialog.close();
      return true;
    } else if (this.keysDialog !== undefined) {
      this.keysDialog.close();
      return true;
    } else {
      return false;
    }
  }

  /**
   * The harness panel: MODE (the active session's switches, kept for new sessions too), SESSION (its
   * name) and HARNESS (the bundle, the hub). The same sections, rows and order in
   * every UI. Without a session only HARNESS.
   */
  panel(): PanelSection[] {
    const tab = this.activeTab();
    const model = tab?.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : undefined;
    const state = model?.state;
    const name = this.nameDraft?.text ?? model?.session?.sessionName ?? "";
    const mode: PanelSection[] =
      state !== undefined
        ? [
            {
              title: "mode",
              items: [
                { kind: "toggle", id: "madness", label: "madness", tone: "error", on: state.madness },
              ],
            },
            {
              title: "session",
              items: [
                { kind: "text", id: "name", label: "name", value: name, placeholder: tab?.title ?? "" },
              ],
            },
          ]
        : [];
    const harness: PanelSection = {
      title: "harness",
      items: [
        { kind: "action", id: "hub", label: "hub…", hint: "network, devices" },
        { kind: "action", id: "logs", label: "logs", hint: "hub events" },
        { kind: "action", id: "restart", label: "restart hub", hint: this.panelHub() ?? "" },
        this.keepAwakeRow(),
        this.lendBrowserRow(),
      ],
    };
    return [...mode, ...(state !== undefined && tab !== undefined ? [this.magicContextSection(tab)] : []), harness, this.updateSection(state !== undefined)];
  }

  /**
   * UPDATE · <hub>: the hub's harness in its configuration (update-section.ts) — the same hub as
   * `restart hub`'s; the versions report first (the session's agent's).
   */
  private updateSection(withSession: boolean): PanelSection {
    const hub = this.panelHub();
    const status = hub !== undefined ? this.client.hubStatus(hub) : undefined;
    const working = [...this.client.agents.values()].filter((agent) => agent.hub === hub && agent.summary.status !== "idle").length;
    return {
      title: `update · ${hub ?? "no hub"}`,
      items: [
        ...(withSession ? [{ kind: "action" as const, id: "dependencies" as const, label: "dependencies", hint: "versions" }] : []),
        ...updateRows({ status, working }).map((row): PanelItem => ({ kind: "action", ...row })),
      ],
    };
  }

  /** A row of UPDATE applied: started, retried, cancelled, switched or rolled back (asked first), a failure's reason shown. */
  private async applyUpdateRow(id: UpdateRowId): Promise<void> {
    const hub = this.panelHub();
    const update = hub !== undefined ? this.client.hubStatus(hub)?.updateRun : undefined;
    if (hub === undefined || update === undefined || !update.recipe) {
      this.notify("info", "this hub's configuration updates harness its own way: update its harness input and rebuild it (or declare `update` in its harness package: docs/operations/install.md)");
      return;
    } else {
      const run = update.run;
      const failed = failedPhase(run, id);
      if (failed !== undefined) {
        const reason = run.phases[failed]?.reason ?? "no reason told";
        this.showList("update", `Update of hub ${hub}: ${failed} failed`, reason.split("\n").map((label) => ({ label })));
      } else {
        switch (id) {
          case "update":
            await this.client.connection(hub).request("update_start", {});
            break;
          case "update.retry":
            await this.client.connection(hub).request("update_start", run.phases.bump?.state === "done" ? { from: "build" } : {});
            break;
          case "update.cancel":
            await this.client.connection(hub).request("update_cancel", {});
            break;
          case "update.switch":
          case "update.rollback": {
            const what = id === "update.switch" ? "switch" : "rollback";
            const ready = what === "switch" ? run.phases.build?.state === "done" && run.phases.switch === undefined && run.running === undefined : run.rollbackTo !== undefined;
            if (ready) {
              this.confirmApply(hub, what, what === "switch" ? (run.to ?? "?") : (run.rollbackTo ?? "?"));
            } else {
              this.notify("info", what === "switch" ? "the update is not built yet" : "nothing to roll back");
            }
            break;
          }
          case "update.bump":
          case "update.build":
            break; // a phase that did not fail: its row only tells
          default:
            throw new Error(`unknown update row: ${JSON.stringify(id satisfies never)}`);
        }
      }
    }
  }

  /** Asked first: the agents that stop, the windows that restart; then applied in this terminal where it can, else by the hub. */
  private confirmApply(hub: string, what: "switch" | "rollback", revision: string): void {
    const working = [...this.client.agents.values()].filter((agent) => agent.hub === hub && agent.summary.status !== "idle").length;
    const agents = working > 0 ? `${working} working agent${working === 1 ? "" : "s"} stop; ` : "";
    const title = `${what === "switch" ? "Switch to" : "Roll back to"} harness ${revision}? ${agents}every harness window on this machine restarts`;
    const here = this.update?.apply !== undefined && this.update.apply.hub === hub ? this.update.apply : undefined;
    this.confirm(title, working > 0 ? `Stop agents and ${what}` : what === "switch" ? "Switch" : "Roll back", async () => {
      await this.client.connection(hub).request("update_apply", { what, terminal: here !== undefined });
      if (here !== undefined) {
        await here.run(what);
      } else {
        this.notify("info", `${what === "switch" ? "switching to" : "rolling back to"} harness ${revision}: hub ${hub} restarts`);
      }
    });
  }

  /** magic-context's settings, as the session's agent last told them (`harness_mc_get`), by tab. */
  private readonly magicContext = new Map<string, MagicContextView | "loading">();

  /**
   * MAGIC CONTEXT: the historian's model (live), memory with its dreamer (new and restarted sessions),
   * the dreamer's model (live; disabled while memory is off). A setting the project's file has is
   * the project's: disabled, noted `project`. Until the agent tells them, the rows wait disabled.
   */
  private magicContextSection(tab: Tab): PanelSection {
    const key = `${tab.hub}/${tab.sessionId}`;
    const view = this.magicContext.get(key);
    if (view === undefined) {
      this.magicContext.set(key, "loading");
      void this.loadMagicContext(tab);
    } else {
      // told, or being asked
    }
    const known = view !== undefined && view !== "loading" ? view : undefined;
    const project = (source: MagicContextSource | undefined): { note?: string } => (source === "project" ? { note: "project" } : {});
    return {
      title: "magic context",
      items: [
        { kind: "value", id: "mc.historian", label: "historian", value: modelValue(known?.historian), disabled: known === undefined || known.historian.source === "project", ...project(known?.historian.source) },
        { kind: "toggle", id: "mc.memory", label: "memory", tone: "success", on: known?.memory.on ?? false, disabled: known === undefined || known.memory.source === "project", ...project(known?.memory.source) },
        { kind: "value", id: "mc.dreamer", label: "dreamer", value: modelValue(known?.dreamer), disabled: known === undefined || !known.memory.on || known.dreamer.source === "project", ...project(known?.dreamer.source) },
      ],
    };
  }

  private async loadMagicContext(tab: Tab): Promise<void> {
    const key = `${tab.hub}/${tab.sessionId}`;
    if (tab.agent === undefined) {
      this.magicContext.delete(key); // asked again once the agent runs
    } else {
      try {
        this.magicContext.set(key, await this.client.connection(tab.hub).call<MagicContextView>(tab.agent.id, { type: "harness_mc_get" }));
      } catch (error) {
        this.magicContext.delete(key);
        this.client.log.warn("magic_context_get_failed", { hub: tab.hub, session: tab.sessionId, error: error instanceof Error ? error.message : String(error) });
      }
      this.client.changed();
    }
  }

  /** A magic-context setting through the session's agent; the panel shows what the file says now. */
  private async setMagicContext(tab: Tab & { agent: NonNullable<Tab["agent"]> }, setting: MagicContextSetting): Promise<void> {
    const view = await this.client.connection(tab.hub).call<MagicContextView>(tab.agent.id, { type: "harness_mc_set", setting });
    this.magicContext.set(`${tab.hub}/${tab.sessionId}`, view);
    this.client.changed();
  }

  /**
   * How far from a field's edges its cursor stays while the text goes on (`ui.scrollOff.vertical`,
   * lines, 2 by default; `ui.scrollOff.horizontal`, characters, 10): the chat's field and every
   * single-line one.
   */
  scrollOff(): { vertical: number; horizontal: number } {
    const number = (key: string, fallback: number): number => {
      const value = this.client.ui.get(key);
      return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback;
    };
    return { vertical: number("ui.scrollOff.vertical", 2), horizontal: number("ui.scrollOff.horizontal", 10) };
  }

  private told: Keymap | undefined;

  private noSession(): string {
    const keymap = this.keymap();
    return `no session here: ${keymap.hint("tabs.new")} starts one, ${keymap.hint("tabs.open")} opens one`;
  }

  /**
   * The client's keys: the global actions' own, with the overrides of its settings (`keys.*`); an
   * override left out is told once in the status line.
   */
  keymap(): Keymap {
    const keymap = keymapOf(this.client.ui.values);
    if (keymap !== this.told) {
      const before = this.told?.problems ?? [];
      this.told = keymap;
      for (const problem of keymap.problems.filter((line) => !before.includes(line))) {
        this.client.log.warn("keys_override", { problem });
        this.notify("warning", problem);
      }
    } else {
      // told already
    }
    return keymap;
  }

  /** How the UI acts on an action chosen in the panel (its own act: quitting, sending, the strip, the rest the workbench's). */
  uiAct: ((action: ActionId) => Promise<void> | void) | undefined;

  /** The hub the HARNESS rows act on: the active session's, else the home one. */
  private panelHub(): string | undefined {
    return this.activeTab()?.hub ?? this.client.home;
  }

  /** The session name being typed in the panel, and where it goes. */
  private nameDraft: { node: string; agent: string; text: string; timer: unknown } | undefined;

  /** The panel's name field changed: the session gets the name NAME_APPLY_MS after the last change. */
  editSessionName(text: string): void {
    const tab = this.activeTab();
    if (tab?.agent === undefined) {
      return;
    } else {
      if (this.nameDraft !== undefined) {
        this.clock.clearTimeout(this.nameDraft.timer);
      } else {
        // the first change of this edit
      }
      const draft = { node: tab.hub, agent: tab.agent.id, text, timer: undefined as unknown };
      draft.timer = this.clock.setTimeout(() => void this.applySessionName(draft), NAME_APPLY_MS);
      this.nameDraft = draft;
      this.client.changed();
    }
  }

  /** The name field is left (another row, the panel closed): the typed name applies now. */
  async commitSessionName(): Promise<void> {
    const draft = this.nameDraft;
    if (draft !== undefined) {
      this.clock.clearTimeout(draft.timer);
      this.nameDraft = undefined;
      await this.applySessionName(draft);
      this.client.changed();
    } else {
      // nothing typed
    }
  }

  private async applySessionName(draft: { node: string; agent: string; text: string }): Promise<void> {
    const name = draft.text.trim();
    if (name === "") {
      // pi keeps a name: an emptied field leaves it as it was
    } else {
      await this.client
        .connection(draft.node)
        .call(draft.agent, { type: "set_session_name", name })
        .catch((error: unknown) => this.notify("error", `session name: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  /**
   * Applies a panel row. True when the panel stays open (a toggle or a value: the change shows in
   * it), false when it closes first (an action: what it shows is not under the panel).
   */
  async applyPanel(id: PanelId): Promise<boolean> {
    const item = this.panel()
      .flatMap((section) => section.items)
      .find((candidate) => candidate.id === id);
    if (item === undefined) {
      this.notify("warning", `${id}: not here now`);
      return true;
    } else if (id === "keep.awake" && item.kind === "toggle" && item.disabled === true) {
      // why not, as its hub says
      const hub = this.panelHub();
      const reason = hub !== undefined ? this.client.hubStatus(hub)?.keepAwake?.reason : undefined;
      this.notify("info", `keep awake: ${reason ?? "its hub does not tell it"}`);
      return true;
    } else if ((item.kind === "toggle" || item.kind === "value") && item.disabled === true) {
      return true; // it cannot change now: its look says so
    } else if (item.kind === "action" || id === "mc.historian" || id === "mc.dreamer") {
      // an action, or a model's list: what opens is not under the panel
      await this.commitSessionName();
      this.closeOverlay("panel");
      await this.choosePanel(id);
      return false;
    } else if (item.kind === "text") {
      return true; // a field takes typing, not applying
    } else {
      await this.choosePanel(id);
      return true;
    }
  }

  /** The /hub dialog of a hub (default: the active session's, else the home one), in the editor's place. */
  openHubDialog(name: string | undefined): void {
    const hub = name ?? this.panelHub();
    if (hub === undefined || !this.client.connections.has(hub)) {
      this.notify("warning", hub === undefined ? "no hub" : `hub ${hub} is not connected`);
    } else {
      const api = (): HubApi => this.client.connection(hub);
      this.hubDialog = new HubDialog(hub, {
        status: () => this.client.hubStatus(hub),
        load: () => this.client.askStatus(hub, "hub_status", {}),
        network: (change) => this.client.askStatus(hub, "hub_network_set", change),
        providerProxy: (change) => this.client.askStatus(hub, "hub_provider_proxy_set", change),
        pair: (device) => api().request("device_pair", device !== undefined ? { name: device } : {}),
        rename: (device, to) => this.client.askStatus(hub, "device_rename", { name: device, to }),
        revoke: (device) => this.client.askStatus(hub, "device_revoke", { name: device }),
        copy: (text) => this.copyText(text),
        now: () => this.clock.now(),
        changed: () => this.client.changed(),
        notify: (message) => this.notify("info", message),
        close: () => {
          this.hubDialog = undefined;
          this.client.changed();
        },
      });
      this.client.changed();
    }
  }

  /**
   * /browser: the browser of the machine the window is on (its home hub; the active tab's without
   * one) opened, or brought to the front.
   */
  async openBrowser(): Promise<void> {
    const home = this.client.home !== undefined && this.client.connections.has(this.client.home) ? this.client.home : undefined;
    const hub = home ?? this.activeTab()?.hub;
    if (hub === undefined) {
      this.notify("warning", "no hub to open the browser of");
    } else {
      try {
        await this.client.connection(hub).request("browser_open", {});
      } catch (error) {
        this.notify("error", `browser: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** The servers this client lends each other hub (`mcp.offerTo`). */
  private offerTo(): Record<string, string[]> {
    const value = this.client.ui.get(OFFER_SETTING);
    return typeof value === "object" && value !== null ? (value as Record<string, string[]>) : {};
  }

  /** The hub the active session runs on when it is another machine's than the window's: the one this machine's browser may be lent to. */
  private browserBorrower(): string | undefined {
    const home = this.client.home !== undefined && this.client.connections.has(this.client.home) ? this.client.home : undefined;
    const active = this.activeTab()?.hub;
    return home !== undefined && active !== undefined && active !== home ? active : undefined;
  }

  /** The panel's switch that lends this machine's browser to the active session's hub (`browser-on-<machine>` there). */
  /** The panel hub's keep-awake (hub/keep-awake.ts): on or off; held now; unavailable on its machine. */
  private keepAwakeRow(): PanelItem {
    const hub = this.panelHub();
    const status = hub !== undefined ? this.client.hubStatus(hub)?.keepAwake : undefined;
    if (status === undefined) {
      return { kind: "toggle", id: "keep.awake", label: "keep awake", tone: "success", on: false, disabled: true, note: "unknown" };
    } else if (!status.available) {
      return { kind: "toggle", id: "keep.awake", label: "keep awake", tone: "success", on: false, disabled: true, note: "unavailable" };
    } else {
      return { kind: "toggle", id: "keep.awake", label: "keep awake", tone: "success", on: status.enabled, ...(status.held ? { note: "held" } : {}) };
    }
  }

  private lendBrowserRow(): PanelItem {
    const borrower = this.browserBorrower();
    return borrower !== undefined
      ? { kind: "toggle", id: "lend.browser", label: "lend browser", tone: "success", on: (this.offerTo()[borrower] ?? []).includes("browser"), note: borrower }
      : // the session runs here: its browser is this machine's own
        { kind: "toggle", id: "lend.browser", label: "lend browser", tone: "success", on: false, disabled: true, note: "local" };
  }

  /** /cfg:keys in the editor's place: the actions' keys, the client's own set by a press. */
  openKeysDialog(): void {
    this.picker = undefined;
    this.keysDialog = new KeysDialog({
      keymap: () => this.keymap(),
      commands: async () => {
        const all = (await this.commands()) as { name: string; source?: string }[];
        const own = new Set(CLIENT_COMMANDS.map((command) => command.name));
        const order = ["harness", "extension", "prompt", "skill"];
        return all
          .filter((command) => !NO_KEY_COMMANDS.has(command.name))
          .map((command) => ({ name: command.name, source: own.has(command.name) ? "harness" : (command.source ?? "") }))
          .sort((a, b) => (a.source === "harness" && b.source === "harness" ? 0 : order.indexOf(a.source) - order.indexOf(b.source) || a.name.localeCompare(b.name)));
      },
      save: (entries) => this.client.ui.setMany(entries),
      changed: () => this.client.changed(),
      close: () => {
        this.keysDialog = undefined;
        this.client.changed();
      },
    });
    this.client.changed();
  }

  /**
   * A command by its key (/cfg:keys): the client's own as typed, else the active session's — sent to
   * the session itself, never to a task chosen in the list, the draft untouched — once the session
   * says it has it (an unknown `/name` would reach the model as text).
   */
  async runCommand(name: string, quit: () => void): Promise<void> {
    if (CLIENT_COMMANDS.some((command) => command.name === name)) {
      await this.clientCommand(`/${name}`, quit);
    } else {
      const tab = await this.servedTab();
      if (tab?.agent === undefined) {
        this.notify("warning", this.noSession());
      } else {
        const api = this.client.connection(tab.hub);
        const agentId = tab.agent.id;
        try {
          const { commands } = await api.call<{ commands: { name: string }[] }>(agentId, { type: "get_commands" });
          if (!commands.some((command) => command.name === name)) {
            this.notify("warning", `no /${name} in this session`);
          } else {
            await api.call(agentId, { type: "harness_prompt", text: `/${name}`, mode: modeOfText(`/${name}`).mode });
          }
        } catch (error) {
          this.notify("error", error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  /** A read-only list in the editor's place (a report, the hub's log). */
  private showList(id: string, title: string, lines: { label: string; description?: string }[]): void {
    this.openPicker({ id, title, items: lines.map((line, index) => ({ value: String(index), ...line })), choose: () => undefined });
  }

  async choosePanel(value: PanelId): Promise<void> {
    const tab = this.activeTab();
    const agent = tab?.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : undefined;
    if (value === "update" || value.startsWith("update.")) {
      await this.applyUpdateRow(value as UpdateRowId);
    } else if (value === "hub") {
      this.openHubDialog(undefined);
    } else if (value === "keep.awake") {
      const hub = this.panelHub();
      const status = hub !== undefined ? this.client.hubStatus(hub)?.keepAwake : undefined;
      if (hub !== undefined && status !== undefined) {
        await this.client.connection(hub).request("settings_set", { key: "hub.keepAwake", value: !status.enabled });
      } else {
        this.notify("info", "keep awake: this hub does not tell it");
      }
    } else if (value === "lend.browser") {
      const borrower = this.browserBorrower();
      if (borrower !== undefined) {
        const current = this.offerTo();
        const servers = (current[borrower] ?? []).filter((server) => server !== "browser");
        const on = !(current[borrower] ?? []).includes("browser");
        await this.client.ui.set(OFFER_SETTING, { ...current, [borrower]: on ? [...servers, "browser"] : servers });
      } else {
        this.notify("info", "the session runs on this machine: its browser is the session's own");
      }
    } else if (value === "restart") {
      const hub = this.panelHub();
      if (hub === undefined) {
        this.notify("warning", "no hub");
      } else {
        const agents = [...this.client.agents.values()].filter((agent) => agent.hub === hub).length;
        this.confirm(`Restart hub ${hub}? Stops ${agents} agents and their background tasks`, "Restart", async () => {
          await this.client.connection(hub).request("hub_restart", {});
        });
      }
    } else if (value === "logs") {
      try {
        const { lines } = await this.client.homeRequest("logs_tail", { lines: 300 });
        this.showList("logs", `Log of ${this.client.home ?? "the hub"}`, [...lines].reverse().map((line) => ({ label: logLine(line) })));
      } catch (error) {
        this.notify("error", error instanceof Error ? error.message : String(error));
      }
    } else if (tab?.agent === undefined || agent === undefined) {
      this.notify("warning", "no session");
    } else if (value === "mc.historian" || value === "mc.dreamer" || value === "mc.memory") {
      const live = { ...tab, agent: tab.agent };
      const view = this.magicContext.get(`${tab.hub}/${tab.sessionId}`);
      try {
        if (value === "mc.memory") {
          await this.setMagicContext(live, { key: "memory", on: !(view !== undefined && view !== "loading" && view.memory.on) });
        } else {
          const key = value === "mc.historian" ? "historian" : "dreamer";
          const shown = view !== undefined && view !== "loading" ? view[key] : undefined;
          const initial = shown?.ref !== undefined ? `ref:${shown.ref}` : shown?.model;
          await this.pickModel(tab, key === "historian" ? "Historian model" : "Dreamer model", { refs: true, current: shown?.thinking, ...(initial !== undefined ? { initial } : {}) }, async (choice) =>
            choice !== undefined ? this.setMagicContext(live, { key, choice }) : undefined,
          );
        }
      } catch (error) {
        this.notify("error", `magic context: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (value === "dependencies") {
      const { text } = await this.client.connection(tab.hub).call<{ text: string }>(tab.agent.id, { type: "harness_report" });
      this.showList("dependencies", `Dependencies (hub ${tab.hub})`, [...text.split("\n"), ...(this.update?.lines() ?? [])].map((label) => ({ label })));
    } else {
      const state = agent.state;
      switch (value) {
        case "madness":
          await this.client.connection(tab.hub).call(tab.agent.id, { type: "harness_set", madness: !state.madness });
          break;
        case "name":
          break; // a field: typing applies it (editSessionName)
        default:
          throw new Error(`panel row ${value} has no change`);
      }
    }
  }

  /* ----- actions (input/actions.ts): every UI acts through these ----- */

  async act(action: ActionId): Promise<void> {
    const tab = this.activeTab();
    this.client.log.info("action", { action, ...(tab !== undefined ? { hub: tab.hub, session: tab.sessionId } : {}) });
    const api = tab !== undefined ? this.client.connections.get(tab.hub) : undefined;
    const agentId = tab?.agent?.id;
    const call = async (record: { type: string; [key: string]: unknown }): Promise<void> => {
      if (api !== undefined && agentId !== undefined) {
        await api.call(agentId, record);
      } else {
        this.notify("warning", this.noSession());
      }
    };
    try {
      switch (action) {
        case "tabs.next":
        case "tabs.prev": {
          const tabs = this.hubTabs();
          const at = tabs.findIndex((candidate) => tab !== undefined && sameTab(candidate, tab));
          // from a folder's choice (no session shown): the first or the last of the hub's
          const target = at === -1 ? (action === "tabs.next" ? tabs[0] : tabs.at(-1)) : tabs[(at + (action === "tabs.next" ? 1 : tabs.length - 1)) % tabs.length];
          if (target !== undefined) {
            await this.gotoTab(target.index);
          } else {
            // no tabs on this hub
          }
          break;
        }
        case "tabs.new": {
          const hub = this.hub();
          if (hub === undefined || !this.client.connections.has(hub)) {
            this.notify("warning", "no hub to start a session on: none of yours is online");
          } else {
            this.openNewSession(hub);
          }
          break;
        }
        case "tabs.close":
          // closes what is shown: a task shown stops (its view stays), a session's tab closes, a
          // folder's choice goes back (as esc does)
          if (tab !== undefined && this.selectedItem(tab) !== "session") {
            await this.stopShown(tab, this.selectedItem(tab));
          } else if (tab !== undefined) {
            await this.closeTab(tab.index);
          } else if (this.shown?.kind === "choice") {
            await this.shown.choice.key("escape");
          } else {
            this.notify("warning", this.noSession());
          }
          break;
        case "tabs.open":
          await this.openSessionPicker();
          break;
        case "help.open":
          await this.openHelp();
          break;
        case "browser.open":
          await this.openBrowser();
          break;
        case "tabs.moveDown":
        case "tabs.moveUp":
          if (tab !== undefined) {
            await this.moveTabBy(tab, action === "tabs.moveDown" ? 1 : -1);
          } else {
            this.notify("warning", this.noSession());
          }
          break;
        case "hubs.next":
        case "hubs.prev":
          await this.chooseHubBy(action === "hubs.next" ? 1 : -1);
          break;
        case "items.next":
        case "items.prev":
          if (tab !== undefined) {
            const items = this.items(tab, this.client.full.get(agentKey(tab.hub, agentId ?? ""))?.state);
            const index = items.findIndex((item) => item.id === this.selectedItem(tab));
            const next = items[Math.max(0, Math.min(items.length - 1, index + (action === "items.next" ? 1 : -1)))];
            this.select(tab, next?.id ?? "session");
          } else {
            // no session
          }
          break;
        case "resources.reload":
          // the session's /reload: at once when idle; during a run the instructions go to the model now, the rest after it
          await call({ type: "harness_prompt", text: "/reload", mode: tab?.mode ?? "build" });
          break;
        case "queue.edit":
          if ((await this.editQueue(tab)) === 0) {
            this.notify("info", "no queued messages");
          } else {
            // in the field
          }
          break;
        case "panel.toggle":
          this.toggleOverlay("panel");
          break;
        case "prompt.edit":
          if (tab !== undefined && !this.editing.has(`${tab.hub}/${tab.sessionId}`)) {
            // the draft as typed goes first: the editor opens on it
            await this.flushDrafts();
            // a new editor: the one that exited before is done
            this.client.promptEditor(tab.hub, tab.sessionId, tab.cwd, () => this.draftText(tab), true);
            this.editing.add(`${tab.hub}/${tab.sessionId}`);
            this.client.changed();
          } else {
            // no session, or its editor is open: only its exit closes it
          }
          break;
        case "terminal.toggle":
          if (tab !== undefined) {
            this.updateView(tab, { terminal: this.view(tab).terminal !== true });
            this.client.changed();
          } else {
            // no session: no directory for a terminal
          }
          break;
        case "model.select":
          await this.openModelPicker();
          break;
        case "thinking.cycle":
          await call({ type: "cycle_thinking_level" });
          break;
        case "tools.expand":
          if (tab !== undefined) {
            this.updateView(tab, { expanded: !this.view(tab).expanded });
          } else {
            // no session
          }
          break;
        case "run.abort":
          if (!this.dismiss()) {
            // the queued messages come back into the field first: the run stopping does not take them
            await this.editQueue(tab);
            await call({ type: "abort" });
          } else {
            // Esc closed an overlay or the picker
          }
          break;
        case "transcript.search":
          if (this.searchState === undefined) {
            this.openSearch();
          } else {
            this.stepSearch(-1);
          }
          break;
        case "app.quit":
        case "editor.submit":
        case "editor.newline":
        case "clipboard.paste":
        case "transcript.pageUp":
        case "transcript.pageDown":
        case "transcript.top":
        case "transcript.bottom":
          break; // the UI's own: quitting, its editor, its clipboard, its scrolling
        default:
          throw new Error(`unknown action: ${String(action satisfies never)}`);
      }
    } catch (error) {
      this.notify("error", error instanceof Error ? error.message : String(error));
    }
    this.client.changed();
  }

  /**
   * A tab shows at once (from what was loaded ahead); its agent starts meanwhile, and its transcript
   * carries on. `index` among all tabs: a click on a tab, the keys' neighbours.
   */
  async gotoTab(index: number): Promise<void> {
    const tab = this.tabs()[index];
    await this.activate(index);
    await this.ensureAgent(tab);
    this.client.changed();
  }

  /**
   * Logs in to a provider on the active session's hub (where its agents read auth.json): a list of
   * providers, then the login's steps as interactions in the editor's place.
   */
  async loginPicker(initial?: string): Promise<void> {
    const tab = this.activeTab();
    if (tab?.agent === undefined) {
      this.notify("warning", "no session: logins are stored on a session's hub");
    } else {
      const node = tab.hub;
      const agentId = tab.agent.id;
      const api = this.client.connection(node);
      const { providers } = await api.call<{ providers: LoginProvider[] }>(agentId, { type: "harness_login_providers" });
      this.openPicker({
        id: "login",
        title: `Log in on ${node}`,
        items: providers.map((provider) => ({
          value: `${provider.id}\u0000${provider.authType}`,
          label: `${provider.configured ? "✓ " : ""}${provider.name}`,
          description: provider.authType === "oauth" ? (provider.subscription ? "subscription" : "account") : "API key",
        })),
        ...(initial !== undefined ? { initial } : {}),
        choose: (value) => {
          const [provider, authType] = value.split("\u0000") as [string, "oauth" | "api_key"];
          // the login runs on the hub; its steps arrive as `login` interactions
          void api
            .call<{ back?: true }>(agentId, { type: "harness_login", provider, authType })
            .then((result) => (result.back === true ? this.loginPicker(value) : this.notify("info", `logged in to ${provider} on ${node}`)))
            .catch((error: unknown) => {
              const message = error instanceof Error ? error.message : String(error);
              this.notify(message === "Login cancelled" ? "info" : "error", `login to ${provider}: ${message}`);
            });
        },
      });
    }
  }

  /**
   * Stops a background task of the active session (`t7/t1`: its subagent's own, through its agent);
   * `force`: a command stopped already, still running, is killed (SIGKILL).
   */
  async stopTask(taskId: string, force = false): Promise<void> {
    const tab = this.activeTab();
    const owner = tab?.agent !== undefined ? taskOwner(taskId, tab.agent.id, this.client.full.get(agentKey(tab.hub, tab.agent.id))?.state.tasks ?? []) : undefined;
    if (tab?.agent === undefined || owner === undefined) {
      this.notify("warning", tab?.agent === undefined ? "no session here" : `no task ${taskId}`);
    } else {
      try {
        await this.client.connection(tab.hub).call(owner.agentId, { type: "harness_task_stop", taskId: owner.taskId, ...(force ? { force: true } : {}) });
      } catch (error) {
        this.notify("error", error instanceof Error ? error.message : String(error));
      }
    }
  }

  /**
   * Ctrl+D on a task's view: a running command gets SIGTERM, and once stopped but still running,
   * SIGKILL; a subagent is stopped with its tasks; an ended task is told so.
   */
  private async stopShown(tab: Tab, itemId: string): Promise<void> {
    const tasks = tab.agent !== undefined ? (this.client.full.get(agentKey(tab.hub, tab.agent.id))?.state.tasks ?? []) : [];
    const [own, of] = itemId.split("/");
    const parent = tasks.find((task) => task.id === own);
    const task = of === undefined ? parent : parent?.kind === "subagent" ? parent.facts.tasks?.find((candidate) => candidate.id === of) : undefined;
    if (task === undefined) {
      this.notify("warning", `no task ${itemId}`);
    } else if (task.endedAt !== undefined) {
      this.notify("info", `${itemId} has ended`);
    } else if (task.kind === "command" && task.state === "stopped") {
      // asked to stop already and still running: killed
      await this.stopTask(itemId, true);
    } else {
      await this.stopTask(itemId);
    }
  }

  /** The operator's own command in the session (pi's user bash): its run shows in the transcript. */
  async operatorBash(command: string, excludeFromContext: boolean): Promise<void> {
    const tab = await this.servedTab();
    if (tab?.agent === undefined) {
      this.notify("warning", this.noSession());
    } else {
      try {
        await this.client.connection(tab.hub).call(tab.agent.id, { type: "bash", command, excludeFromContext });
      } catch (error) {
        this.notify("error", error instanceof Error ? error.message : String(error));
      }
    }
  }

  async logout(provider: string): Promise<void> {
    const tab = this.activeTab();
    if (tab?.agent === undefined) {
      this.notify("warning", "no session: logins are stored on a session's hub");
    } else {
      await this.client.connection(tab.hub).call(tab.agent.id, { type: "harness_logout", provider });
      this.notify("info", `logged out of ${provider} on ${tab.hub}`);
    }
  }

  /**
   * Ctrl+H, /help: the keys, the commands and what the session loaded (its last record of it) at the
   * transcript's end, or one of harness's documents of the session's hub (the chosen hub's without
   * a session), this window's own and never the model's.
   */
  async openHelp(): Promise<void> {
    const tab = this.activeTab();
    const hub = tab?.hub ?? this.hub();
    if (hub === undefined || !this.client.connections.has(hub)) {
      this.notify("warning", `no hub for the help: ${hub !== undefined ? hubUnavailable(hub, this.client.hubs.get(hub)) : "none"}`);
    } else {
      const { docs } = await this.client.connection(hub).request("docs_list", {});
      const KEYS = "\u0000keys";
      this.openPicker({
        id: "help",
        title: "Help",
        items: [{ value: KEYS, label: "Keys, commands and what this session loaded" }, ...docs.map((doc) => ({ value: doc.path, label: doc.title, description: doc.path }))],
        choose: async (value) => {
          if (value === KEYS) {
            this.showKeys(tab);
          } else {
            await this.showDocument(hub, value);
          }
        },
      });
    }
  }

  /** The help's tables at the end of the session's transcript, with what the session loaded as it last recorded it. */
  private showKeys(tab: Tab | undefined): void {
    const model = this.shownModel();
    if (tab === undefined || model === undefined) {
      this.notify("warning", "no session to show the help in");
    } else {
      const inventory = model.inventory;
      const key = `help:${tab.sessionId}:${this.clock.now()}`;
      model.appendLocal(helpItems(key, this.keymap(), CLIENT_COMMANDS, inventory));
      if (inventory === undefined) {
        this.notify("info", "what the session loaded is known once its agent starts");
      } else {
        // shown with the keys
      }
    }
  }

  /** One of harness's documents of `hub` at the end of the session's transcript: this window's own. */
  async showDocument(hub: string, path: string): Promise<void> {
    const tab = this.activeTab();
    const model = this.shownModel();
    if (tab === undefined || model === undefined) {
      this.notify("warning", "no session to show the document in");
    } else {
      const document = await this.client.connection(hub).request("docs_read", { path });
      const key = `doc:${document.path}:${this.clock.now()}`;
      model.appendLocal([{ kind: "document", key, hub, ...document }]);
      // read from its beginning
      this.revealing = { key, seq: (this.revealing?.seq ?? 0) + 1 };
      this.client.changed();
    }
  }

  /** A link of a document shown: another document of its hub (relative to it), shown too. */
  async openDocumentLink(item: { hub: string; path: string }, href: string): Promise<void> {
    const target = href.split("#")[0] ?? "";
    const base = item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/") + 1) : "";
    const parts: string[] = [];
    for (const part of `${base}${target}`.split("/")) {
      if (part === "..") {
        parts.pop();
      } else if (part !== "." && part !== "") {
        parts.push(part);
      } else {
        // the same directory
      }
    }
    const path = parts.join("/");
    if (!path.endsWith(".md")) {
      this.notify("warning", `${href}: not a harness document`);
    } else {
      await this.showDocument(item.hub, path).catch((error: unknown) => this.notify("warning", error instanceof Error ? error.message : String(error)));
    }
  }

  /** The item the UI brings into sight next (Screen.reveal). */
  private revealing: { key: string; seq: number } | undefined;

  /** Ctrl+O, /open: the sessions of the chosen hub (the one whose tabs the strip shows), the newest first. */
  async openSessionPicker(): Promise<void> {
    const hub = this.hub();
    if (hub === undefined || !this.client.connections.has(hub)) {
      this.notify("warning", `no hub to open a session from: ${hub !== undefined ? hubUnavailable(hub, this.client.hubs.get(hub)) : "none"}`);
    } else {
      const sessions = [...(await this.client.sessions(hub))].sort((a, b) => b.modified - a.modified);
      this.openPicker({
        id: "sessions",
        title: `Open a session on ${hub}`,
        items: sessions.slice(0, 300).map((session) => ({
          value: session.id,
          label: session.name ?? session.firstMessage?.split("\n")[0]?.slice(0, 60) ?? session.id.slice(0, 8),
          description: `${session.agent !== undefined ? "running · " : ""}${session.cwd} · ${new Date(session.modified).toLocaleString()}`,
        })),
        choose: async (value) => {
          const found = sessions.find((candidate) => candidate.id === value);
          if (found !== undefined) {
            await this.openSession(hub, found);
          } else {
            // the list changed meanwhile
          }
        },
      });
    }
  }

  async openModelPicker(): Promise<void> {
    const tab = this.activeTab();
    if (tab?.agent === undefined) {
      this.notify("warning", "no session");
    } else {
      const api = this.client.connection(tab.hub);
      const agentId = tab.agent.id;
      const agent = this.client.full.get(agentKey(tab.hub, agentId));
      const followed = agent?.state.model?.ref;
      const model = agent?.session?.model;
      const initial = followed !== undefined ? `ref:${splitThinking(followed).base}` : model !== undefined ? `${model.provider}/${model.id}` : undefined;
      await this.pickModel(tab, "Model", { refs: true, current: agent?.session?.thinkingLevel, ...(initial !== undefined ? { initial } : {}) }, async (choice) => {
        if (choice !== undefined) {
          await api.call(agentId, { type: "harness_model_select", choice });
        } else {
          // every row of this list is a model
        }
      });
    }
  }

  /**
   * A model of the session's agent chosen from a list (Favorites, pi's enabledModels, first; `refs`:
   * the family references too, which follow its newest model): `choose` gets `provider/id` or `ref:…`.
   */
  private async pickModel(tab: Tab, title: string, options: ModelPickOptions, choose: (choice: ModelChoice | undefined, value: string) => Promise<void>): Promise<void> {
    if (tab.agent === undefined) {
      this.notify("warning", "no session");
    } else {
      const api = this.client.connection(tab.hub);
      const agentId = tab.agent.id;
      let listing = await api.call<ModelListing>(agentId, { type: "get_available_models" });
      const levels = new Map<string, string[]>([...listing.models, ...listing.favorites].map((model) => [`${model.provider}/${model.id}`, model.thinkingLevels]));
      const families = options.refs ? familyRefs(listing.models) : [];

      // each row's star and level: a model starts at the level a list last set it to, else a favorite at
      // its pinned one, else at the current one; a change of either is kept at once (the session's own level stays)
      const rows = new Map<string, ModelRow>();
      const valueOf = (favorite: Favorite): string => (favorite.ref !== undefined ? `ref:${favorite.ref}` : `${favorite.provider}/${favorite.id}`);
      const rowOf = (value: string, model: string, pinned: string | undefined): void => {
        if (!rows.has(value)) {
          const known = levels.get(model) ?? [];
          const kept = listing.levels[value.startsWith("ref:") ? value.slice("ref:".length) : value];
          rows.set(value, { favorite: false, default: false, levels: known, level: clampLevel(known, kept ?? pinned ?? options.current) });
        } else {
          // the same row in the other list
        }
      };
      // the default's row: a family's reference or an exact model, as the listing names it
      const defaultValue = (): string | undefined => {
        const model = listing.default?.model;
        return model === undefined ? undefined : rows.has(`ref:${model}`) ? `ref:${model}` : model;
      };
      const mark = (): void => {
        const starred = new Set(listing.favorites.map(valueOf));
        const chosen = defaultValue();
        for (const [value, row] of rows) {
          row.favorite = starred.has(value);
          row.default = value === chosen;
        }
      };
      for (const favorite of listing.favorites) {
        rowOf(valueOf(favorite), `${favorite.provider}/${favorite.id}`, favorite.thinking);
      }
      for (const { ref, model } of families) {
        rowOf(`ref:${ref}`, `${model.provider}/${model.id}`, undefined);
      }
      for (const model of listing.models) {
        rowOf(`${model.provider}/${model.id}`, `${model.provider}/${model.id}`, undefined);
      }
      mark();

      // references first: they follow the newest model of their family (plan 6.2)
      const familyItem = (ref: string, id: string): PickerItem => ({ value: `ref:${ref}`, label: `${ref} → ${id}`, description: "the newest of the family, now and later" });
      const all = [
        ...families.map(({ ref, model }) => familyItem(ref, model.id)),
        ...listing.models.map((model) => ({ value: `${model.provider}/${model.id}`, label: `${model.provider}/${model.id}`, ...(model.name !== undefined ? { description: model.name } : {}) })),
      ];
      // the favorites as they are when the list opens or comes back (a star taken off keeps its row
      // till then), the default first; both lists always, the favorites' empty until one is starred
      const scopes = (): { title: string; items: PickerItem[] }[] => {
        const names = new Map(listing.models.map((model) => [`${model.provider}/${model.id}`, model.name]));
        const favorites = listing.favorites.map((favorite): PickerItem => {
          const name = names.get(`${favorite.provider}/${favorite.id}`);
          return favorite.ref !== undefined ? familyItem(favorite.ref, favorite.id) : { value: valueOf(favorite), label: `${favorite.provider}/${favorite.id}`, ...(name !== undefined ? { description: name } : {}) };
        });
        const chosen = defaultValue();
        const first = favorites.find((item) => item.value === chosen) ?? all.find((item) => item.value === chosen);
        const ordered = first !== undefined ? [first, ...favorites.filter((item) => item.value !== chosen)] : favorites;
        return [
          { title: "Favorites", items: ordered },
          { title: "All", items: all },
        ];
      };
      const choiceOf = (value: string, row: ModelRow): ModelChoice => {
        const thinking = row.level !== undefined ? { thinking: row.level } : {};
        const slash = value.indexOf("/");
        return value.startsWith("ref:") ? { ref: value.slice("ref:".length), ...thinking } : { provider: value.slice(0, slash), id: value.slice(slash + 1), ...thinking };
      };

      // the levels kept one after another: the last step is what stays
      let keeping: Promise<void> = Promise.resolve();
      const models: ModelRows = {
        row: (value) => rows.get(value),
        step: (value, delta) => {
          const row = rows.get(value);
          const at = row?.level !== undefined ? row.levels.indexOf(row.level) : -1;
          const level = row !== undefined && at >= 0 ? row.levels[Math.max(0, Math.min(row.levels.length - 1, at + delta))] : undefined;
          if (row !== undefined && level !== undefined && level !== row.level) {
            row.level = level;
            const choice = choiceOf(value, row);
            // a failed keep is said by its own step; the next one still goes
            keeping = keeping.catch(() => undefined).then(async () => {
              listing = await api.call<ModelListing>(agentId, { type: "harness_model_level", choice });
              mark();
            });
            return keeping;
          } else {
            return Promise.resolve(); // a row without levels to choose, or at its end already
          }
        },
        toggle: async (value) => {
          const row = rows.get(value);
          if (listing.favoritesLocked !== undefined) {
            throw new Error(listing.favoritesLocked);
          } else if (row === undefined) {
            return; // not a row of a model
          } else if (row.default) {
            return; // the default is a favorite while it is the default
          } else {
            listing = await api.call<ModelListing>(agentId, { type: "harness_favorite", choice: choiceOf(value, row), on: !row.favorite });
            mark();
          }
        },
        makeDefault: async (value) => {
          const row = rows.get(value);
          if (row === undefined) {
            return; // not a row of a model
          } else {
            listing = await api.call<ModelListing>(agentId, { type: "harness_model_default", choice: choiceOf(value, row) });
            mark();
          }
        },
        ...(listing.favoritesLocked !== undefined ? { locked: listing.favoritesLocked } : {}),
      };
      // the row selected: a model reference names a family's row or an exact model's
      const selected = options.initial === undefined || rows.has(options.initial) || !rows.has(`ref:${options.initial}`) ? options.initial : `ref:${options.initial}`;
      const shown = scopes();
      const initial = selected !== undefined && shown[0]?.items.some((item) => item.value === selected) !== true && shown.length > 1 ? 1 : 0;
      this.openPicker({
        id: "model",
        title,
        items: shown[initial]?.items ?? [],
        scopes: shown,
        scope: initial,
        rescope: scopes,
        models,
        ...(selected !== undefined ? { initial: selected } : {}),
        choose: async (value) => {
          const row = rows.get(value);
          await choose(row !== undefined ? choiceOf(value, row) : undefined, value);
        },
      });
    }
  }

  /** Keys for, and the width of, a bridged component of the active session. */
  async componentInput(componentId: string, data: string): Promise<void> {
    await this.componentCall({ type: "harness_component_input", componentId, data });
  }

  async componentResize(componentId: string, width: number, rows?: number): Promise<void> {
    await this.componentCall({ type: "harness_component_resize", componentId, width, ...(rows !== undefined ? { rows } : {}) });
  }

  /** The pointer at a cell of a bridged component. */
  async componentMouse(componentId: string, event: ComponentMouse): Promise<void> {
    await this.componentCall({ type: "harness_component_mouse", componentId, event });
  }

  private async componentCall(record: { type: string; [key: string]: unknown }): Promise<void> {
    const tab = this.activeTab();
    if (tab?.agent !== undefined) {
      await this.client
        .connection(tab.hub)
        .call(tab.agent.id, record)
        .catch((error: unknown) => this.notify("error", error instanceof Error ? error.message : String(error)));
    } else {
      // the session is gone with its component
    }
  }

  async answer(interactionId: string, value: unknown): Promise<void> {
    const tab = this.activeTab();
    if (tab?.agent !== undefined) {
      // the session's own interaction, or one of its subagents'
      const owner = [tab.agent, ...this.descendants(tab.hub, tab.agent.id)].find((candidate) =>
        this.client.full.get(agentKey(tab.hub, candidate.id))?.interactions.some((request) => request.id === interactionId),
      );
      try {
        await this.client.connection(tab.hub).call((owner ?? tab.agent).id, { type: "harness_interaction_response", interactionId, answer: value });
      } catch (error) {
        this.notify("error", `answer not delivered: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      this.notify("error", "the session's agent is gone");
    }
  }

  /** Sends the editor's text to the active session in the mode it asks for. */
  /**
   * The active tab with its agent: a session starting (after a restart, a hub's restart, a tab opened
   * again) is waited for, so what the operator sends meanwhile reaches it rather than nothing.
   */
  private async servedTab(): Promise<Tab | undefined> {
    const tab = this.activeTab();
    if (tab === undefined || tab.agent !== undefined || tab.unavailable !== undefined) {
      return tab;
    } else {
      await this.ensureAgent(tab);
      return this.tabs().find((candidate) => sameTab(candidate, tab));
    }
  }

  async prompt(text: string, mode: RunMode): Promise<void> {
    const tab = await this.servedTab();
    if (tab?.agent === undefined) {
      this.notify("warning", this.noSession());
    } else {
      const selected = this.selectedItem(tab);
      const agent = this.client.full.get(agentKey(tab.hub, tab.agent.id));
      // the subagent chosen in the list, or the one running in the foreground: the session's text goes
      // to it (a command's view has no field: nothing of the operator goes to its input)
      const foreground = agent?.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.facts.foreground === true && (candidate.state === "running" || candidate.state === "waiting"));
      const chosen = agent?.state.tasks.find((candidate) => candidate.id === selected && candidate.kind === "subagent");
      const task = chosen ?? (selected === "session" ? foreground : undefined);
      const api = this.client.connection(tab.hub);
      try {
        if (task !== undefined) {
          // a subagent's steering: through the session that runs it
          await api.call(tab.agent.id, { type: "harness_task_send", taskId: task.id, text });
        } else {
          // the field emptied as it sent (its UI's own step): what is typed since is the next message's
          await api.call(tab.agent.id, { type: "harness_prompt", text, mode });
        }
      } catch (error) {
        this.notify("error", error instanceof Error ? error.message : String(error));
      }
    }
  }

  /**
   * A tab's title: its agent's title or name; else the session's name as read from its file, or as its
   * hub's list has it (known right after connecting, before any session is read); else its folder.
   */
  private tabTitle(record: TabRecord, agent: AgentInfo | undefined): string {
    const file = record.sessionFile;
    const stored = this.client.storedModel(record.hub, file)?.session?.sessionName;
    const title = agent?.summary.title !== undefined && agent.summary.title !== "" ? agent.summary.title : undefined;
    return title ?? agent?.name ?? stored ?? this.client.listedName(record.hub, file) ?? record.cwd.split("/").pop() ?? record.sessionId.slice(0, 8);
  }

  tabs(): Tab[] {
    const shared = tabRecords(this.client);
    const drafts = this.drafts.filter((draft) => !shared.some((record) => sameTab(record, draft)));
    return [...shared, ...drafts].map((record, index) => {
      const agent = [...this.client.agents.values()].find((candidate) => candidate.hub === record.hub && candidate.sessionId === record.sessionId);
      const unavailable = this.client.connections.has(record.hub) ? undefined : hubUnavailable(record.hub, this.client.hubs.get(record.hub));
      // a subagent that waits for the operator makes its session wait too
      const childWaits = agent !== undefined && unavailable === undefined && this.descendants(record.hub, agent.id).some((child) => child.summary.waiting > 0);
      return {
        ...record,
        agent,
        glyph: childWaits ? "◆" : glyphOf(agent?.summary, record.seen, unavailable),
        title: this.tabTitle(record, agent),
        mode: agent?.summary.mode ?? "plan",
        unavailable,
        index,
        draft: index >= shared.length,
      };
    });
  }

  /** The tab of the session the window shows; undefined while it shows a folder's choice, or nothing yet. */
  activeTab(): Tab | undefined {
    const shown = this.shown;
    return shown?.kind === "session" ? this.tabs().find((tab) => sameTab(tab, shown.key)) : undefined;
  }

  /** Whether the window shows this tab's session. */
  private isShown(tab: TabKey): boolean {
    const shown = this.shown;
    return shown?.kind === "session" && sameTab(shown.key, tab);
  }

  /** The items of a session: itself first, then its tasks of both kinds in one list (stripOrder). */
  items(tab: Tab, state: HarnessState | undefined): Item[] {
    // the strip's sessions block above names the session: its row is its own agent, `agent`, in its mode's color
    const session: Item = { kind: "session", id: "session", label: "agent", detail: tab.mode.toUpperCase(), glyph: tab.glyph === "⊘" ? "⊘" : tab.glyph };
    const seen = this.tasksSeen.get(tab.sessionId);
    const now = this.clock.now();
    // live subagents and background processes right under `agent`, then the rest; while one runs,
    // how long; after, a command's exit code (its glyph says the rest, a subagent's alone)
    const row = (task: Task, id: string, indent: string): Item => ({
      kind: task.kind === "command" ? "task" : "subagent",
      id,
      label: `${indent}${taskLabel(task)}`,
      detail: task.endedAt === undefined ? duration(now - task.startedAt) : task.kind === "command" && task.facts.exitCode !== undefined ? String(task.facts.exitCode) : "",
      glyph: taskGlyph(task, seen),
      // its text in the color of the mode its end is handled in (no word for it: the row is short)
      mode: task.resultMode,
    });
    // a subagent's own tasks right under it, indented, in the same order (`t7/t1`: its t1)
    const tasks: Item[] = stripOrder(state?.tasks ?? []).flatMap((task) => [
      row(task, task.id, ""),
      ...(task.kind === "subagent" ? stripOrder(task.facts.tasks ?? []).map((own) => row(own, `${task.id}/${own.id}`, "  ")) : []),
    ]);
    return [session, ...tasks];
  }

  selectedItem(tab: Tab): string {
    return this.view(tab).selected;
  }

  select(tab: Tab, itemId: string): void {
    this.updateView(tab, { selected: itemId });
    if (itemId !== "session") {
      this.tasksSeen.set(tab.sessionId, this.clock.now());
    } else {
      // the session itself
    }
    this.client.changed();
  }

  /** Activates a tab and marks what it shows as seen (shared through its hub's workspace). */
  async activate(index: number): Promise<void> {
    const tabs = this.tabs();
    this.client.log.info("tab_activate", { index, ...(tabs[index] !== undefined ? { hub: tabs[index].hub, session: tabs[index].sessionId } : {}) });
    // the draft of the tab left goes to its hub now
    void this.flushDrafts();
    if (tabs.length === 0) {
      // no session to show: what is shown stays (the choice of a folder, or nothing yet)
    } else {
      const tab = tabs[Math.max(0, Math.min(index, tabs.length - 1))];
      if (tab !== undefined) {
        this.show({ kind: "session", key: { hub: tab.hub, sessionId: tab.sessionId } });
        this.shownPlace = tabs.filter((candidate) => candidate.hub === tab.hub && candidate.index < tab.index).length;
        this.usedAt.set(`${tab.hub}/${tab.sessionId}`, this.clock.now());
        this.lastActive.set(tab.hub, tab.sessionId);
      } else {
        // tabs is not empty
      }
      if (tab?.agent !== undefined) {
        await this.client.follow(tab.hub, tab.agent.id);
        this.markSeen(tab);
        this.showHelp(tab);
      } else {
        // its agent is not running: it starts, the tab shows from what was loaded meanwhile
        void this.ensureAgent(tab);
      }
    }
    this.client.changed();
  }

  /** What a tab did is seen up to its last activity (a workspace change: a repeated one changes nothing, so it is not sent). */
  markSeen(tab: Tab): void {
    const activity = tab.agent?.summary.lastActivity;
    if (activity !== undefined && (tab.seen ?? 0) < activity && !tab.draft) {
      this.client.changeTabs(tab.hub, { kind: "seen", sessionId: tab.sessionId, seen: activity });
    } else {
      // nothing new, or a window's own tab
    }
  }

  /**
   * The model's reaction to what it holds (never the drawing's): the session shown, done or failed
   * since it was last seen, is seen — once per activity, whatever redraws follow.
   */
  private seeShown(): void {
    const tab = this.activeTab();
    if (tab !== undefined && (tab.glyph === "✓" || tab.glyph === "✗")) {
      this.markSeen(tab);
    } else {
      // nothing shown, or nothing it finished unseen
    }
  }

  /** The index of a tab in the current set. */
  /** A tab's place among this window's tabs (the shared ones, then its own drafts). */
  private tabIndex(tab: TabKey): number {
    return this.tabs().findIndex((record) => sameTab(record, tab));
  }

  /* ----- drafts: the message being written in each tab, the hub's (shared by every device) ----- */

  /** Sessions whose draft this window writes in the prompt editor now (`hub/sessionId`). */
  private readonly editing = new Set<string>();

  /** A session's prompt editor closed with the draft's text: this window's editor ends; a window's own session's text is its draft (a shared one's comes from its hub). */
  private editorClosed(hub: string, session: string, text: string): void {
    this.editing.delete(`${hub}/${session}`);
    this.draftSync.editorClosed({ hub, sessionId: session }, text);
    this.client.changed();
  }

  /** The hubs' workspaces changed, or a hub came back (its workspace the same as before): the drafts follow them (drafts.ts). */
  private followDrafts(): void {
    const changed = [...this.client.workspaces].filter(([hub, workspace]) => {
      const followed = this.draftsFollowed.get(hub);
      return followed?.workspace !== workspace || followed.over !== this.client.connections.get(hub);
    });
    if (changed.length > 0) {
      for (const [hub, workspace] of changed) {
        this.draftsFollowed.set(hub, { workspace, over: this.client.connections.get(hub) });
      }
      this.draftSync.hubChanged();
    } else {
      // the same workspaces
    }
  }

  /**
   * The session's queued messages (steering, then follow-ups) back into the field, before what is
   * typed there, as pi's dequeue does; one the model took meanwhile stays in the transcript, not
   * here. Returns how many came back.
   */
  private async editQueue(tab: Tab | undefined): Promise<number> {
    if (tab?.agent === undefined) {
      return 0; // no session: no queue
    } else {
      const { steering, followUp } = await this.client.connection(tab.hub).call<{ steering: string[]; followUp: string[] }>(tab.agent.id, { type: "clear_queue" });
      const queued = [...steering, ...followUp];
      if (queued.length === 0) {
        return 0;
      } else {
        this.draftSync.replace(tab, [queued.join("\n\n"), this.draftText(tab)].filter((part) => part.trim() !== "").join("\n\n"));
        return queued.length;
      }
    }
  }

  /** A tab's message as its field has it. */
  draftText(tab: TabKey): string {
    return this.draftSync.text(tab);
  }

  /** What a tab's field shows and its version: a UI puts the text into its field when the version is another than it put in last. */
  draftField(tab: TabKey): DraftField {
    return this.draftSync.field(tab);
  }

  /** Whether a tab's draft is open in a prompt editor (here or in another window): its field takes no typing then. */
  draftLocked(tab: TabKey): boolean {
    return this.draftSync.locked(tab);
  }

  /** The operator typed in a tab's field: its text now (to its hub within a second, and on leaving the tab). */
  setDraft(tab: TabKey, text: string): void {
    this.draftSync.typed(tab, text);
  }

  /** A tab's field text replaced by the window (a prefill, a file's mention, a voice message): one undoable step in the field. */
  replaceDraft(tab: TabKey, text: string): void {
    this.draftSync.replace(tab, text);
  }

  /** The drafts typed here go to their hubs now (leaving a tab, quitting). */
  async flushDrafts(): Promise<void> {
    await this.draftSync.flush();
  }

  /**
   * A large paste goes to the session as a file among its attachments (on its hub, so the agent reads
   * it wherever it runs): the path to put into the message. Never folded into the field.
   */
  async pasteFile(tab: TabKey, text: string): Promise<string> {
    // its UTF-8 bytes as base64, in every client (Node, a browser, the app)
    const base64 = btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));
    const { path } = await this.client.connection(tab.hub).request("attachments_put", { session: tab.sessionId, name: "pasted.txt", base64 });
    this.client.log.info("paste_kept", { hub: tab.hub, session: tab.sessionId, path, chars: text.length });
    return path;
  }

  /**
   * Whether a session differs from a new one besides its draft: a message in its transcript, or a
   * name. (A new session takes the current defaults of model, thinking and modes: changing them there
   * changes the defaults, so they never tell it apart.)
   */
  private differs(tab: TabKey & { agent: HubAgent | undefined }): boolean {
    const model = tab.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : undefined;
    const named = (model?.session?.sessionName ?? tab.agent?.name ?? "") !== "";
    return named || talked(model);
  }

  /**
   * A draft to its hub, written over `base` (drafts.ts): the session joins the workspace when it
   * differs from a new one, and leaves it when wiped back to one. Refused (another text there, or its
   * prompt editor open): the hub's workspace is read again, its text current for the drafts.
   */
  private async writeDraft(key: TabKey, text: string, base: string): Promise<DraftWrite> {
    // the tab as it is now (its agent may have started since the draft was typed: its file known)
    const tab = this.tabs().find((candidate) => sameTab(candidate, key));
    const file = tab?.agent?.sessionFile ?? tab?.sessionFile;
    if (tab === undefined) {
      return "later"; // closed meanwhile: nothing to write
    } else if (!this.client.connections.has(tab.hub)) {
      this.notify("warning", `the draft of ${tab.title} was not kept: ${hubUnavailable(tab.hub, this.client.hubs.get(tab.hub))}`);
      return "offline";
    } else if (file === undefined) {
      return "later"; // a new session whose agent is starting: its file comes with it, the draft goes then (startAgent)
    } else {
      const api = this.client.connection(tab.hub);
      const keep = this.differs(tab);
      const record: TabRecord = { hub: tab.hub, sessionId: tab.sessionId, sessionFile: file, cwd: tab.cwd };
      if (!keep && !this.drafts.some((draft) => sameTab(draft, record))) {
        // it may leave the workspace: the window's own already, so the hub's event telling the others
        // (it may come before this answer) never finds the tab missing here
        this.drafts = [...this.drafts, record];
      } else {
        // it stays in the workspace, or is the window's own already
      }
      try {
        const workspace = await api.request("workspace_draft_set", { tab: { sessionId: tab.sessionId, sessionFile: file, cwd: tab.cwd }, text, base, keep });
        const shared = workspace.tabs.some((candidate) => candidate.sessionId === tab.sessionId);
        this.client.log.info("draft_saved", { hub: tab.hub, session: tab.sessionId, chars: text.length, shared });
        // joined: every client has it; left: this window's own again — before the workspace is
        // applied, so the tab is never missing from the window between the two
        this.drafts = shared ? this.drafts.filter((draft) => !sameTab(draft, record)) : this.drafts.some((draft) => sameTab(draft, record)) ? this.drafts : [...this.drafts, record];
        this.client.applyWorkspace(tab.hub, workspace);
        this.client.changed();
        return "written";
      } catch (error) {
        if (error instanceof RequestError && (error.code === "conflict" || error.code === "draft_locked")) {
          this.client.log.info("draft_refused", { hub: tab.hub, session: tab.sessionId, code: error.code });
          const workspace = await api.request("workspace_get", {}).catch(() => undefined);
          if (workspace === undefined) {
            // the hub went before it told what won: written again when it is back, and refused with it then
            return "offline";
          } else {
            this.drafts = workspace.tabs.some((candidate) => candidate.sessionId === tab.sessionId) ? this.drafts.filter((draft) => !sameTab(draft, record)) : this.drafts;
            this.client.applyWorkspace(tab.hub, workspace);
            return error.code === "conflict" ? "conflict" : "locked";
          }
        } else if (!(error instanceof RequestError)) {
          return "offline"; // the connection's: the text stays here and goes when the hub is back
        } else {
          this.notify("warning", `the draft of ${tab.title} was not kept: ${error instanceof Error ? error.message : String(error)}`);
          return "failed";
        }
      }
    }
  }

  /** A window's own session whose transcript got a message joins the workspace (its draft with it). */
  private joinTalked(): void {
    this.joining.want(
      this.tabs()
        .filter((tab) => tab.draft && (tab.agent?.sessionFile ?? tab.sessionFile) !== undefined && this.differs(tab))
        .map((tab) => ({ key: `${tab.hub}/${tab.sessionId}`, ground: this.client.connections.get(tab.hub), attempt: () => this.draftSync.flush(tab, true) })),
    );
  }

  /** The joins, each made once over a connection: one the hub refused is not asked again at every change. */
  private readonly joining = new Pursuit();

  /**
   * A new session on the hub, in `cwd`: its id from the hub at once, its tab of this window alone (a
   * draft) at once, its agent starting meanwhile as any tab's does (`starting…`). The tab joins the
   * shared tab set with its first message; closed before that, nothing of it remains. Done when its
   * agent runs.
   */
  async newTab(hub: string, cwd: string, agent: AgentWait = "wait"): Promise<Tab | undefined> {
    const { sessionId, cwd: at } = await this.client.connection(hub).request("session_new", { cwd });
    const record: TabRecord = { hub, sessionId, cwd: at };
    this.drafts = [...this.drafts, record];
    await this.activate(this.tabIndex(record));
    await this.agentFor(record, agent);
    return this.tabs().find((tab) => sameTab(tab, record));
  }

  /** Opens a stored session: its tab at once, its agent starting meanwhile (the hub's, if one runs already). */
  async openSession(hub: string, session: { id: string; path: string; cwd: string }, agent: AgentWait = "wait"): Promise<void> {
    const index = this.tabs().findIndex((tab) => tab.hub === hub && tab.sessionId === session.id);
    if (index !== -1) {
      await this.activate(index);
    } else {
      const record: TabRecord = { hub, sessionId: session.id, sessionFile: session.path, cwd: session.cwd };
      this.client.changeTabs(hub, { kind: "open", tab: tabRef(record) });
      await this.activate(this.tabIndex(record));
      await this.agentFor(record, agent);
    }
  }

  /**
   * The agent of a tab just opened: waited for, or (a window's start: its first frame waits for no
   * agent) started in the background, the tab saying `starting…` meanwhile.
   */
  private async agentFor(record: TabRecord, agent: AgentWait): Promise<void> {
    const started = this.ensureAgent(this.tabs().find((tab) => sameTab(tab, record)));
    switch (agent) {
      case "wait":
        await started;
        break;
      case "background":
        started.catch((error: unknown) => this.notify("error", `the session's agent did not start: ${error instanceof Error ? error.message : String(error)}`));
        break;
      default:
        throw new Error(`unknown agent wait: ${String(agent satisfies never)}`);
    }
  }

  /**
   * A tab whose agent was started must find it: a tab that does not is a window that shows a session
   * no agent serves, which the log and the status line say at once (never an empty window).
   */
  private expectAgent(tab: TabKey, agentId: string): void {
    const shown = this.tabs().find((candidate) => sameTab(candidate, tab));
    const found = shown?.agent;
    if (found?.id === agentId) {
      // the tab is served
    } else if (shown === undefined) {
      // closed while its agent started (here or by another client): nothing shows it
      this.client.log.info("tab_closed_starting", { hub: tab.hub, session: tab.sessionId, agent: agentId });
    } else {
      const known = this.client.agents.get(agentKey(tab.hub, agentId));
      this.client.log.error("tab_agent_unmatched", { hub: tab.hub, session: tab.sessionId, agent: agentId, agentHub: known?.hub, agentSession: known?.sessionId, found: found?.id });
      this.notify("error", `the session ${tab.sessionId.slice(0, 8)} started, but its tab does not find its agent ${agentId}`);
    }
  }

  /** Tabs whose agent is starting now (`hub/sessionId`), with the start: `starting…` shows only for them. */
  private readonly starting = new Map<string, Promise<void>>();

  /**
   * A tab whose agent is not running gets one, on its session file. A file never written (a session
   * with a draft and no message) starts a new session in its folder in the tab's place, the draft
   * going with it; a file that is gone takes its tab with it, and the status line says so.
   */
  async ensureAgent(tab: Tab | undefined): Promise<void> {
    const key = tab !== undefined ? `${tab.hub}/${tab.sessionId}` : "";
    const pending = this.starting.get(key);
    if (pending !== undefined) {
      await pending; // starting already: done when it is
    } else if (tab === undefined || tab.agent !== undefined || tab.unavailable !== undefined) {
      return; // nothing to start
    } else {
      // known as starting before it begins: the screen shows `starting…` from the first frame
      const started = Promise.resolve().then(() => this.startAgent(tab, key));
      this.starting.set(key, started);
      await started;
    }
  }

  /** A tab whose session file is gone (removed on its hub): out of the workspace, and said. */
  private async removeGoneTab(tab: Tab): Promise<void> {
    this.client.changeTabs(tab.hub, { kind: "close", sessionId: tab.sessionId });
    this.notify("warning", `tab ${tab.title}: its session file is gone, the tab was removed`);
  }

  private async startAgent(tab: Tab, key: string): Promise<void> {
    this.client.changed();
    this.client.log.info("tab_start", { hub: tab.hub, session: tab.sessionId, file: tab.sessionFile, cwd: tab.cwd });
    try {
      // a tab with no file yet is a new session: its agent starts it with the tab's own id
      await this.startOn(tab, tab.sessionFile !== undefined && tab.sessionFile !== "" ? { sessionFile: tab.sessionFile } : { cwd: tab.cwd, sessionId: tab.sessionId });
    } catch (error) {
      this.client.log.warn("tab_start_failed", { hub: tab.hub, session: tab.sessionId, error: error instanceof Error ? error.message : String(error) });
      if (error instanceof RequestError && error.code === "not_found" && this.draftText(tab) !== "") {
        // its file was never written (a draft, no message): the session starts with its own id
        await this.startOn(tab, { cwd: tab.cwd, sessionId: tab.sessionId }).catch((again: unknown) => this.notify("error", `tab ${tab.title}: ${again instanceof Error ? again.message : String(again)}`));
      } else if (error instanceof RequestError && error.code === "not_found") {
        await this.removeGoneTab(tab);
      } else if (error instanceof RequestError && error.code === "folder_gone" && tab.sessionFile !== undefined) {
        // the session goes on only forked into another folder: chosen when its tab is in sight
        if (this.isShown(tab)) {
          this.openForkChoice(tab, tab.sessionFile, tab.cwd);
        } else {
          this.notify("warning", `tab ${tab.title}: its folder ${tab.cwd} is gone; open it to fork it into another`);
        }
      } else {
        this.notify("error", `tab ${tab.title}: ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      this.starting.delete(key);
      this.client.changed();
      // a draft typed while the agent started goes now that its session's file is known
      void this.draftSync.flush();
      for (const listener of this.settledListeners) {
        listener();
      }
    }
  }

  /**
   * This client's keys and commands (help.ts), this window's own, at the start of a session without
   * a message; what the session loaded comes with it as its own entry.
   */
  private showHelp(tab: Tab): void {
    const model = tab.agent !== undefined ? this.client.full.get(agentKey(tab.hub, tab.agent.id)) : undefined;
    if (model === undefined) {
      return; // no agent yet (it comes with it)
    } else if (talked(model)) {
      return; // a conversation: the help is Ctrl+H's
    } else {
      model.setLocal(undefined, helpItems(`help:${tab.sessionId}`, this.keymap(), CLIENT_COMMANDS));
    }
  }

  /** An agent for a tab's session, on its file or (a new session) its id; the tab must find it. */
  private async startOn(tab: Tab, start: { sessionFile: string } | { cwd: string; sessionId: string }): Promise<void> {
    const { agent } = await this.client.connection(tab.hub).request("agent_start", start);
    this.client.noteAgent(tab.hub, agent);
    this.client.log.info("tab_started", { hub: tab.hub, session: tab.sessionId, agent: agent.id, opened: agent.sessionId });
    this.expectAgent(tab, agent.id);
    if (this.isShown(tab)) {
      // the active tab's agent: followed, as activating a tab with one does
      await this.client.follow(tab.hub, agent.id);
      const served = this.tabs().find((candidate) => sameTab(candidate, tab)) ?? tab;
      this.markSeen(served);
      this.showHelp(served);
    } else {
      // a tab in the background: followed when it is activated
    }
  }

  /** Closes a tab: its agent keeps running on its hub; a draft's agent stops (nothing of it remains). */
  async closeTab(index: number): Promise<void> {
    const chosen = this.tabs()[index];
    // a tab whose agent is starting closes once it has started: a draft's agent then stops with it
    await (chosen !== undefined ? this.starting.get(`${chosen.hub}/${chosen.sessionId}`) : undefined);
    const closed = chosen !== undefined ? this.tabs().find((tab) => sameTab(tab, chosen)) : undefined;
    if (closed === undefined) {
      return; // no such tab
    } else {
      // gone from the tabs, and the window on the next one, before anything is awaited: what is typed
      // from now on is the next session's, never the closed one's
      if (closed.draft) {
        this.drafts = this.drafts.filter((draft) => !sameTab(draft, closed));
        this.draftSync.forget(closed);
      } else {
        this.draftSync.forget(closed);
        this.client.changeTabs(closed.hub, { kind: "close", sessionId: closed.sessionId });
      }
      // the closed session shown: its neighbour shows, or the choice of a new one's folder (never a
      // field without a session); another tab closed leaves what is shown as it is
      this.followShown();
      // a draft's agent stops: nothing of it remains
      if (closed.draft && closed.agent !== undefined) {
        await this.client
          .connection(closed.hub)
          .request("agent_close", { agent: closed.agent.id })
          .catch(() => undefined);
      } else {
        // a session's agent keeps running on its hub; a draft without one has nothing to stop
      }
    }
  }

  /** Moves a session one place up or down among its hub's (Ctrl+Shift+↑/↓). */
  async moveTabBy(tab: Tab, delta: -1 | 1): Promise<void> {
    const tabs = this.hubTabs();
    const at = tabs.findIndex((candidate) => sameTab(candidate, tab));
    const neighbour = at >= 0 ? tabs[at + delta] : undefined;
    if (neighbour !== undefined && !tab.draft && !neighbour.draft) {
      await this.moveTab(tab.index, neighbour.index);
    } else {
      // at the edge, or a window's own session (not among the hub's tabs yet)
    }
  }

  /** Moves a tab (indexes among all tabs) to another place among its hub's. */
  async moveTab(from: number, to: number): Promise<void> {
    const records = tabRecords(this.client);
    const moved = records[from];
    const target = records[to];
    if (moved !== undefined && target !== undefined && target.hub === moved.hub) {
      // to the target's place: after it going down, after the one before it going up
      const hubRecords = records.filter((record) => record.hub === moved.hub);
      const place = hubRecords.findIndex((record) => sameTab(record, target));
      const after = from < to ? target.sessionId : (hubRecords.filter((record) => !sameTab(record, moved))[place - 1]?.sessionId ?? null);
      this.client.changeTabs(moved.hub, { kind: "move", sessionId: moved.sessionId, after });
    } else {
      // no such tab, or another hub's place
    }
  }
}
