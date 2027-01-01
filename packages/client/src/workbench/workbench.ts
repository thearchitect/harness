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
import type { InteractionRequest } from "#protocol/interactions.ts";
import type { AgentInfo, BrowserItem, BundleNews, WorkspaceData, WorkspaceEntry } from "#protocol/hub.ts";
import { pastesAsFile } from "../input/paste.ts";
import { applyTabChanges, firstBlockEnd, separatorName, tabsOfEntries, type TabChange, type TabRef } from "#protocol/workspace-changes.ts";
import { problemText } from "#protocol/documents/document.ts";
import { RequestError } from "../connection.ts";
import { type HarnessState, type RunMode } from "#protocol/state.ts";
import type { ActionId } from "../input/actions.ts";
import { keymapOf, type Keymap } from "../input/policy.ts";
import type { AgentModel } from "../model/agent-model.ts";
import type { TranscriptSource } from "../model/transcript-source.ts";
import { agentKey, hubUnavailable, type ClientModel, type HubAgent, type HubApi } from "../model/client-model.ts";
import { HubDialog, type HubDialogScreen } from "./hub-dialog.ts";
import { deviceRows, networkRows, permissionRows, PROXY_WITH_CREDENTIALS, proxyRows, secretsRow } from "./hub-section.ts";
import { permissionRowId, requestWay } from "#protocol/permissions.ts";
import { hasCredentials } from "#protocol/provider-gate.ts";
import { ownUiRows, uiSections, wholeNumber, type UiRow } from "./ui-section.ts";
import { CHOICE_SECTIONS, LEND_ROW, PANEL_ROWS, PERMISSIONS_ROW, PANEL_TABS, panelRowNamed, PanelState, sectionOf, type PanelCursor, type PanelId, type PanelItem, type PanelRowId, type PanelNote, type PanelSection, type PanelTab, type PanelView } from "./panel.ts";
import { KeysDialog } from "./keys-dialog.ts";
import { COMMAND_LOG_RETENTION_DAYS, thinkingTitlesOn } from "#protocol/settings-catalog.ts";
import { lentTo, WITHHELD_SETTING, withheldSetting } from "../model/mcp-lending.ts";
import type { TerminalModel } from "../model/terminal-model.ts";
import { Pursuit } from "../model/pursuit.ts";
import { prefetchMode, type Attention } from "../store/planner.ts";
import { ClientFiles, type FileAction, type FileDesk, type FileDrift } from "../files/files.ts";
import type { ShownCard } from "#protocol/documents/entries.ts";
import { formatSize } from "#protocol/file-types.ts";
import { watchStalls } from "#protocol/stall-watch.ts";
import { NewSession } from "./new-session.ts";
import { Drafts, type DraftField, type DraftWrite } from "./drafts.ts";
import { CallbackRelays, type CallbackRelay } from "./callback-relays.ts";
import type { CallbackResponse } from "#protocol/callback.ts";
import type { TaskHeading } from "./task-view.ts";
import { failedPhase, updateAsks, updateRows, type UpdateRowId } from "./update-section.ts";
import { taskLabel, type CommandTask, type SubagentTask, type TimerTask } from "#protocol/tasks.ts";
import { stampedTerminalText } from "#protocol/terminal-text.ts";
import { startingMatch } from "./search.ts";
import { matcherOf, type Matcher } from "../model/item-text.ts";
import { sameSight, type Sight } from "../model/transcript-viewport.ts";
import { whenAnswered } from "../store/store.ts";
import {
  activeTabOf,
  anchorKey,
  descendantsOf,
  goesByTime,
  hubOf,
  hubRowsOf,
  itemsOf,
  matchesOf,
  modelOf,
  sameTab,
  editorModeOf,
  screenOf,
  searchStart,
  shownHubOf,
  shownSessionOf,
  shownTask,
  cycledTab,
  placedOf,
  sessionRowsOf,
  tabsOf,
  taskOwner,
  wantedAgents,
  type Placed,
  type SearchState,
  type Shown,
  type ShownSession,
  type TaskTarget,
  type WantedAgent,
  type WindowData,
} from "./screen.ts";
import { DEFAULT_VIEW, type TabView, type ViewStateStore, type WindowState } from "./view-state.ts";

/** A window's state is kept at most this often. */
export const VIEW_SAVE_MS = 500;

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

/** A session and its agent here (a tab's own, or a subagent's shown in it): what the session's calls go to. */
type AgentSession = { hub: string; sessionId: string; agent: HubAgent | undefined };

/** A key and what it does, for a list's hint line: drawn as pi draws key hints (`tab favorites/all`). */
export type KeyHint = { key: string; does: string };

/** The hint line of a picker: every key it takes, each with what it does. */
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

/** A line over the field; `panel`: the panel's row a click on it opens, and whose hub's. */
export type StatusLine = { level: "info" | "warning" | "error"; text: string; panel?: { id: PanelId; hub: string } };

/** Whether opening a tab waits for its agent (`wait`), or starts it in the background (a window's start). */
export type AgentWait = "wait" | "background";

/** Why a tab's agent starts: the tab shown (activated, opened), or the operator's own input (typing, sending, a command). */
export type StartCause = "shown" | "operator";

/**
 * What the main area shows: the session's transcript (`heading`: the line above it of a session
 * opened from a tab's tasks block, a subagent's), the choice of a new session's folder, a command's
 * output.
 */
export type MainZone =
  | { kind: "transcript"; heading: string | undefined }
  /** Choosing where a new session starts (Ctrl/Alt+N, + new). */
  | { kind: "newSession"; choice: NewSession }
  /**
   * A command: its heading (undefined: the task is gone) above its output; a timer: its heading alone.
   * A task in a terminal: its terminal (once followed) in the output's place, and whether the operator
   * took it over (`captured`: every key and click is its program's but the one that gives it back).
   */
  | { kind: "task"; taskId: string; task: CommandTask | TimerTask | undefined; heading: TaskHeading | undefined; output: string; terminal: TerminalModel | undefined; captured: boolean };

export type EditorZone =
  | { kind: "editor"; mode: RunMode }
  /** `from`: the subagent that asks (an interaction of a subagent of this session). */
  | { kind: "interaction"; request: InteractionRequest; from?: string }
  | { kind: "picker"; picker: Picker }
  /** A hub's paired device, or adding one (the panel's DEVICES). */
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
    /** The messages queued while the model works (steering): they reach it together, in its next request. */
    queue: string[];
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
export type InputTarget = "editor" | "dialog" | "picker" | "component" | "keys" | "search" | "task" | "newSession" | "image";

/** A picture shown over the window (the window's own view: a click on an image of a row). */
export type ShownImage = { uri: string; label: string };


export type Screen = {
  strips: { left: boolean };
  /** The strip's three blocks: the hubs, the chosen hub's sessions, the active session's items. */
  hubs: HubRow[];
  hub: string | undefined;
  /** The chosen hub's tabs (each with its index among all tabs), in the strip's order; `active` indexes these. */
  tabs: Tab[];
  /** The strip's rows of the chosen hub's sessions: its tabs, and the separators between their blocks (never selected). */
  sessions: SessionRow[];
  /** The separator among `sessions` whose name is being typed (its field in its line; a click opened it), by its id. */
  naming: string | undefined;
  active: number;
  /** A new session being placed on this node: its row in the sessions block. */
  newSession: string | undefined;
  /** The tab that frames what is shown: its row in the lane, its tasks block, the field's draft. */
  tab: Tab | undefined;
  /** The session shown (the tab's own, or a subagent chosen in its tasks block): its view and search are its own. */
  session: TabKey | undefined;
  /** The session shown's model: its transcript, the lines over the field, the field's mode, the footer. */
  agent: AgentModel | undefined;
  /** The tab's own session's model: its tasks block. */
  tabModel: AgentModel | undefined;
  items: Item[];
  selected: string;
  zones: Zones;
  input: InputTarget;
  /** A picture shown over the window (Esc closes it). */
  image: ShownImage | undefined;
  toolsExpanded: boolean;
  /** What the session shown left: its draft, where it was scrolled (a UI restores them when it comes back). */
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

/** A row of the session's while none is open. */
const NO_SESSION = { disabled: true, note: "no session", why: "no session is open" } as const;

/** A typed session name goes to the session this long after the last key (pi writes an entry per change). */
export const NAME_APPLY_MS = 400;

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

/** `mode`: the color of a session's row — its mode (a subagent's own, `facts.mode`); none for a command. */
export type Item = { kind: ItemKind; id: string; label: string; detail: string; glyph: Glyph; mode?: RunMode };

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

/**
 * A model of magic-context's as the panel shows it, under its row (it is wider than one): the
 * reference it follows and what it names now, or the model.
 */
function modelValue(model: MagicContextModel | undefined): { value: string; under?: PanelNote[] } {
  if (model === undefined) {
    return { value: "" };
  } else if (model.model === undefined) {
    return { value: "none" };
  } else if (model.ref !== undefined) {
    return { value: "", under: [{ text: joinThinking(model.ref, model.thinking) }, { text: `→ ${model.model.slice(model.model.indexOf("/") + 1)}` }] };
  } else {
    return { value: "", under: [{ text: joinThinking(model.model, model.thinking) }] };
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
  { name: "panel", description: "The panel, on a row of it (/panel proxy)" },
  { name: "tree", description: "Move to another point of the session's tree" },
  { name: "fork", description: "Copy this session into a folder you choose (its own first): its whole history in a new tab beside it" },
  { name: "cfg:keys", description: "Your keys for the actions and commands: press one on a row to set it" },
  { name: "browser", description: "This machine's browser: opened, or brought to the front" },
  { name: "bash", description: "Run a command yourself; the model sees it and its output" },
  { name: "bash-quiet", description: "Run a command yourself, kept out of the model's context" },
  { name: "files", description: "The files shown in this session: open, save, copy them" },
  { name: "export", description: "The session as an HTML page (optionally: where to write it)" },
  { name: "quit", description: "Quit (a hub this window holds stops with it)" },
];

/**
 * The client's commands no key is given (/cfg:keys): those that are actions already (their keys are
 * the actions'), and those that do nothing without an argument.
 */
const NO_KEY_COMMANDS = new Set(["new", "open", "help", "model", "quit", "logout", "bash", "bash-quiet"]);

/** A record as a change of its hub's workspace names it (the hub is the workspace's own). */
function tabRef(record: TabRecord): TabRef {
  return { sessionId: record.sessionId, sessionFile: record.sessionFile ?? "", cwd: record.cwd };
}

/** What names a tab: its session on its hub. */
export type TabKey = { hub: string; sessionId: string };

/**
 * A row of a hub's sessions in the strip: a tab, a separator between two blocks (a row nothing
 * selects; its name, if it has one), or `+ new` at the end of the first block, where a new session goes.
 */
export type SessionRow = { kind: "tab"; tab: Tab } | { kind: "separator"; id: string; name?: string } | { kind: "new" };

/**
 * Where a tab is dropped in the strip: onto a session (its place), onto a separator (first in the
 * block below), onto `+ new` (the end of the first block, where a new session goes), below the list
 * (a new block at the end).
 */
export type DropTarget = { kind: "tab"; tab: TabKey } | { kind: "separator"; id: string } | { kind: "new" } | { kind: "end" };

/** A new separator's id: random, as the client's other ids. */
function separatorId(): string {
  return `sep-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Whether a session is where a new one is: last in its hub's first block, or not among the hub's entries (a window's own). */
function atNewPlace(sessionId: string, entries: readonly WorkspaceEntry[]): boolean {
  const last = entries[firstBlockEnd(entries) - 1];
  const shared = entries.some((entry) => entry.kind === "session" && entry.sessionId === sessionId);
  return !shared || (last?.kind === "session" && last.sessionId === sessionId);
}

/** What is kept of a cut output: from its first whole line (a cut line could start inside an escape sequence). */
function keptLines(text: string): string {
  const newline = text.indexOf("\n");
  return newline !== -1 ? text.slice(newline + 1) : text;
}

/** Whether a session's journal has a message of its conversation (the user's or the assistant's; the operator's own command is the session's too: it has an entry, its file is kept for it). */
function talked(model: AgentModel | undefined): boolean {
  return model?.talked ?? false;
}

export type WorkbenchOptions = {
  /** Where new sessions start (the client's working directory). */
  cwd?: string;
  clock?: Clock;
  update?: UpdateHook;
  /** The themes this UI can draw (`ui.theme` names). */
  themes?: () => string[];
  /** The rows of the panel's UI tab only this kind of UI has (the TUI's images, the app's fonts and notifications): ui-section.ts. */
  uiRows?: () => UiRow[];
  /** Brings a file of a hub to this device (the app downloads it); without it the path is shown. */
  offerFile?: (node: string, path: string) => void;
  /** What this client does with the files shown in its sessions (client/files/): their rows' actions, `/files`; none: no actions. */
  files?: FileDesk;
  /** Whether this window holds its home hub (the TUI's local hub in its process): its row reads `inprocess`. */
  holdsHome?: () => boolean;
  /** `+ add` of the hubs block: pairs this client with a hub (its address, a one-time code). */
  addHub?: (url: string, code: string) => Promise<void>;
  /** Puts text on the device's clipboard (a pairing link). */
  copyText?: (text: string) => void;
  /** Where this window keeps its state between starts (view-state.ts); none: nothing is kept. */
  viewStore?: ViewStateStore;
  /** Loads sessions ahead in the background (store/planner.ts); on by default, `ui.prefetch` tunes it; false: only what the window shows is read, as `ui.prefetch: off`. */
  prefetch?: boolean;
  /** Whether this window listens on its machine's ports for sign-ins of other machines' hubs (callback-relays.ts): the TUI. */
  relays?: boolean;
};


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
  /** The separator whose name the operator is typing: one at a time, the window's alone. */
  private naming: { hub: string; id: string } | undefined;
  private readonly holdsHome: () => boolean;
  private readonly addHub: WorkbenchOptions["addHub"];
  private readonly copyText: (text: string) => void;
  picker: Picker | undefined;
  /** A hub's device, or adding one, in the editor's place. */
  hubDialog: HubDialog | undefined;
  /** /cfg:keys, in the editor's place. */
  keysDialog: KeysDialog | undefined;
  overlays: OverlayKind[] = [];
  /** The picture shown over the window, if any. */
  private shownImage: ShownImage | undefined;
  private searchState: SearchState | undefined;
  /** The followings under way or failed, each made once on one connection (pursuit.ts). */
  private readonly followings = new Pursuit();
  /** Counts the views the workbench put back (Screen.restore). */
  private restored = 0;
  /** The client's own directory (the TUI's); undefined: new sessions ask for one (the app). */
  private readonly cwd: string | undefined;
  private readonly clock: Clock;
  private readonly update: UpdateHook | undefined;
  private readonly themes: () => string[];
  private readonly uiRows: () => UiRow[];
  private readonly offerFile: ((node: string, path: string) => void) | undefined;
  /** The files shown in the window's sessions and what this client does with them (none: no actions). */
  readonly files: ClientFiles | undefined;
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
  /** The shown tasks' output as read (`next`: the byte offset in its log to read on from); `failed`: the read refused, its message shown. */
  private readonly taskOutputs = new Map<string, { text: string; shown: string; next: number; failed?: true }>();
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
        const shared = tabsOfEntries(this.client.workspaces.get(key.hub)?.entries ?? []).find((candidate) => candidate.sessionId === key.sessionId);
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
    this.uiRows = options.uiRows ?? (() => []);
    this.offerFile = options.offerFile;
    this.holdsHome = options.holdsHome ?? (() => false);
    this.addHub = options.addHub;
    this.copyText = options.copyText ?? (() => this.notify("warning", "this client cannot copy"));
    if (options.files !== undefined) {
      const files = new ClientFiles({
        desk: options.files,
        copyText: (text) => this.copyText(text),
        sync: client.sync,
        connection: (hub) => client.connection(hub),
        home: () => client.home,
        tabs: () => this.tabs().map((tab) => ({ hub: tab.hub, sessionId: tab.sessionId, file: tab.sessionFile ?? tab.agent?.sessionFile })),
        log: () => client.log,
      });
      files.plannedBy(client.planner);
      // a file found changed or gone: its row says so
      files.onChange(() => client.changed());
      this.files = files;
    } else {
      this.files = undefined;
    }
    this.viewStore = options.viewStore;
    this.loadsAhead = options.prefetch !== false;
    // a tab's file is gone: the tab goes, unless it holds a draft (its file was never written: its
    // agent starts it with its own id) or its agent runs; a session of a hub's list is only left out
    client.planner.onFailed((hub, file, error) => {
      const tab = this.tabs().find((candidate) => candidate.hub === hub && candidate.agent === undefined && candidate.sessionFile === file);
      if (error instanceof RequestError && error.code === "not_found" && tab !== undefined && this.draftText(tab) === "") {
        void this.removeGoneTab(tab).catch((failure: unknown) => this.notify("error", failure instanceof Error ? failure.message : String(failure)));
      } else {
        // not a tab of this window, another failure, or a session not written yet
      }
    });
    // the window's thread: what was being read when it was held
    this.stopStallWatch = watchStalls((ms) => {
      const reading = client.planner.reading;
      client.log.warn("loop_stall", { ms, ...(reading.length > 0 ? { reading } : {}) });
    });
    client.onChange(() => this.react());
    // its UIs draw the client's models: each holds a window where its view looks, what they attend to is read
    client.attend(
      () => this.attention(),
      () => this.clock.now(),
    );
    client.onEditorClosed = (hub, session, text) => this.editorClosed(hub, session, text);
    client.onClientActive = (hub, active) => (active ? undefined : this.activeOn.delete(hub));
    client.onBrowserSent = (hub, items) => void this.browserSent(hub, items);
    client.onSettingsChanged = (hub, group) => this.settingsChanged(hub, group);
    client.onTerminalFailed = (reason) => this.notify("error", `terminal: ${reason}`);
    client.onWorkspaceRefused = (hub, reason) => this.notify("warning", `hub ${hub} did not take the change of its tabs: ${reason}`);
    client.onDocumentProblem((hub, problem) => this.notify(problem.problem === "newer" ? "warning" : "error", `${hub !== undefined ? `hub ${hub}: ` : ""}${problemText(problem)}`));
  }

  /**
   * Whether the window waits on anything of its own: a request in flight, a read of the planner's, a
   * tab's agent starting. What a hub sends by itself (an agent's records) is not waited on.
   */
  busy(): boolean {
    return this.busyWith().length > 0;
  }

  /** What the window waits on now (busy), named: requests and calls in flight, the planner's reads, a window's drawing of what the store took, agents starting. */
  busyWith(): string[] {
    return [...this.client.inFlightNow(), ...(this.client.planner.busy ? ["reading"] : []), ...(this.client.drawing ? ["drawing"] : []), ...[...this.starts.keys()].map((key) => `starting ${key}`)];
  }

  /** Told whenever something the window waited on ended: it may be idle now (busy). */
  onSettled(listener: () => void): () => void {
    const offs = [this.client.onSettled(listener), this.client.planner.onSettled(listener)];
    this.settledListeners.add(listener);
    return () => {
      for (const off of offs) {
        off();
      }
      this.settledListeners.delete(listener);
    };
  }

  private readonly settledListeners = new Set<() => void>();

  /** Whether sessions are loaded ahead as `ui.prefetch` says (else only what the window shows is read). */
  private readonly loadsAhead: boolean;
  /** When each tab was last active (the order tabs are loaded ahead in). */
  private readonly usedAt = new Map<string, number>();

  /**
   * What the window attends to (the read planner's plan follows it): its tabs in order, the one shown
   * and what its window needs (the whole journal while a search is open on it; the end of a tab
   * whose model is not here yet), the tabs by their last use, `ui.prefetch` — off while the window
   * shows nothing yet (its start has shown no session or folder's choice): the session it opens is
   * read first, never behind other tabs' or the lists' reads begun before it was shown.
   */
  private attention(): Attention {
    const tabs = this.tabs().filter((tab) => tab.unavailable === undefined);
    const active = this.activeTab();
    const shown = active !== undefined ? tabs.findIndex((tab) => sameTab(tab, active)) : -1;
    const used = (index: number): number => this.usedAt.get(`${tabs[index]?.hub}/${tabs[index]?.sessionId}`) ?? 0;
    const recent = tabs.map((_, index) => index).sort((a, b) => used(b) - used(a));
    const attended = tabs.map((tab) => ({ hub: tab.hub, file: tab.sessionFile ?? tab.agent?.sessionFile, probe: tab.agent === undefined }));
    // the session shown's window: the tab's own, or its subagent's (the tab only frames it)
    const session = this.shownSession();
    const searching = this.searchState !== undefined && session !== undefined && sameTab(this.searchState.session, session.key);
    const model = session?.model;
    const source = model !== undefined ? this.client.sourceOf(model) : undefined;
    const file = session?.subagent !== undefined ? (session.agent?.sessionFile ?? this.client.listedSession(session.key.hub, session.key.sessionId)?.path) : attended[shown]?.file;
    const need = source?.need() ?? (session !== undefined && file !== undefined && file !== "" ? { hub: session.key.hub, file, point: "end" as const, edge: undefined, whole: false, probe: false, lanes: [] } : undefined);
    return {
      tabs: attended,
      shown: shown >= 0 ? shown : undefined,
      needs: need !== undefined ? [{ ...need, whole: need.whole || searching }] : [],
      recent,
      prefetch: this.loadsAhead && this.shown !== undefined ? prefetchMode(this.client.ui.values) : "off",
    };
  }

  private readonly stopStallWatch: () => void;

  /** The window closes: its watch of the thread stopped. */
  stop(): void {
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
    const hub = shownHubOf(this.shown);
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

  /**
   * Everything the window does because of what it holds, at each change of it, before any UI draws
   * (the first to hear of a change): the one place, apart from the operator's actions, where the
   * window writes. Each reaction brings one thing in line and does nothing when it is so already, so
   * the changes they make themselves end; what may fail is attempted once (pursuit.ts).
   */
  private react(): void {
    this.joinTalked();
    this.followDrafts();
    this.followShown();
    this.followStored();
    this.decideHelp();
    this.seeShown();
    this.followWindows();
    this.files?.refresh();
    this.sayKeyProblems();
    this.takeLinks();
    this.takeAgentText();
    this.startSearch();
    this.followTerminal();
    const held = this.held();
    this.followAgents(wantedAgents(held));
    this.followTask(shownTask(held));
    this.tickWhile(goesByTime(held));
  }

  /** What the window holds now, to be read alone (screen.ts). */
  private held(): WindowData {
    return {
      client: this.client,
      now: this.clock.now(),
      keymap: this.keymap(),
      holdsHome: this.holdsHome(),
      shown: this.shown,
      restoredHub: this.restoredHub,
      own: this.drafts,
      naming: this.naming,
      views: this.views,
      starting: this.startsAsked,
      tasksSeen: this.tasksSeen,
      taskOutputs: this.taskOutputs,
      notice: this.notice,
      news: this.update?.news?.(),
      picker: this.picker,
      hubDialog: this.hubDialog,
      keysDialog: this.keysDialog,
      overlays: this.overlays,
      image: this.shownImage,
      search: this.searchState,
      prefill: this.prefill,
      link: this.link,
      relays: this.callbacks.list(),
      terminal: this.terminalShown,
      tty: this.ttyShown !== undefined ? { ...this.ttyShown, captured: this.captured === this.ttyShown.key } : undefined,
      reveal: this.revealing,
      restored: this.restored,
    };
  }

  /** Everything a UI draws, for a screen `width` columns wide and the mode the field's text asks for (screen.ts): reading alone. */
  screen(width: number, editor: { mode: RunMode }): Screen {
    return screenOf(this.held(), width, editor);
  }

  /** The agents what is shown needs in full: each followed once on its connection; a failure is told, never repeated by itself. */
  private followAgents(wanted: readonly WantedAgent[]): void {
    this.followings.want(
      wanted.map(({ hub, agentId, told }) => ({
        key: agentKey(hub, agentId),
        ground: this.client.connections.get(hub),
        attempt: async () => {
          try {
            await this.client.follow(hub, agentId);
          } catch (error) {
            this.client.log.warn("follow_failed", { hub, agent: agentId, error: error instanceof Error ? error.message : String(error) });
            if (error instanceof RequestError && error.code === "agent_gone") {
              // exited as it was followed: its exit tells the rest (a crash's line, or nothing)
            } else if (told) {
              this.notify("error", error instanceof Error ? error.message : String(error));
            } else {
              // a subagent's: its own row and glyph stay in the strip
            }
          }
        },
      })),
    );
  }

  /** The index of the session shown among all tabs; undefined while the window shows no session. */
  get active(): number | undefined {
    const tab = this.activeTab();
    return tab !== undefined ? tab.index : undefined;
  }

  /** The hub the strip shows (hubOf). */
  hub(): string | undefined {
    return hubOf(this.client, this.shown, this.restoredHub);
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
  /**
   * Every tab without its agent (shown or not, its agent starting meanwhile or not at all): drawn from
   * the store, its model made once, its state (tasks, mode, footer, name) folded from its file as the
   * read planner copies it; a window held for it only among those kept (ClientModel.sourceFor).
   */
  private followStored(): void {
    for (const tab of this.tabs()) {
      const file = tab.sessionFile;
      if (tab.agent !== undefined || tab.unavailable !== undefined || file === undefined || file === "") {
        // its agent's model, or nothing written
      } else if (this.client.storedModel(tab.hub, file) !== undefined || !this.client.connections.has(tab.hub)) {
        // made already, or its hub not here
      } else {
        this.client.openStored(tab.hub, file, { sessionId: tab.sessionId, cwd: tab.cwd });
      }
    }
    // a subagent shown whose agent is gone: its session as read from its file, as a tab's
    const session = this.shownSession();
    const listed = session?.subagent !== undefined ? this.client.listedSession(session.key.hub, session.key.sessionId) : undefined;
    if (session === undefined || session.agent !== undefined || listed === undefined) {
      // no subagent shown, its agent here, or its session not on its hub's list (yet)
    } else if (this.client.storedModel(session.key.hub, listed.path) !== undefined || !this.client.connections.has(session.key.hub)) {
      // made already, or its hub not here
    } else {
      this.client.openStored(session.key.hub, listed.path, { sessionId: session.key.sessionId, cwd: listed.cwd });
    }
  }

  /** Tabs whose help is decided once their window is ready (by `hub/sessionId`): whether they talked is read from what the store holds then. */
  private readonly helpPending = new Map<string, string>();

  /** The help of each pending tab decided, once its window is ready; a tab closed, or served by another agent, dropped. */
  private decideHelp(): void {
    for (const [key, agentId] of [...this.helpPending]) {
      const tab = this.tabs().find((candidate) => `${candidate.hub}/${candidate.sessionId}` === key);
      const model = tab?.agent?.id === agentId ? this.client.full.get(agentKey(tab.hub, agentId)) : undefined;
      if (tab === undefined || model === undefined) {
        this.helpPending.delete(key); // closed, or its agent another (or not followed any more)
      } else if (!model.windowReady) {
        // not yet: whether it talked is not known
      } else {
        this.helpPending.delete(key);
        this.showHelp(tab);
      }
    }
  }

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
    return hubRowsOf(this.client, this.holdsHome());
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
        title: "Add a hub: its address (wss://...)",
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

  /** /fork: a copy of the session shown (a subagent's too: its copy a tab after its tab's), in a folder chosen as a new session's is. */
  private forkActive(): void {
    const session = this.shownSession();
    const tab = session?.tab;
    const subagent = session?.subagent;
    const listed = session !== undefined && subagent !== undefined ? this.client.listedSession(session.key.hub, session.key.sessionId) : undefined;
    const file = subagent !== undefined ? (session?.agent?.sessionFile ?? listed?.path) : (tab?.agent?.sessionFile ?? tab?.sessionFile);
    const model = session?.agent !== undefined ? session.model : undefined;
    if (tab === undefined) {
      this.notify("warning", "no session to fork");
    } else if (file === undefined || file === "" || (model !== undefined && !talked(model))) {
      this.notify("warning", "nothing to fork: the session has no message yet");
    } else if (model?.running === true) {
      this.notify("warning", "the session is working: fork it when it is idle");
    } else if (subagent !== undefined) {
      this.openForkChoice(tab, file, undefined, { title: taskLabel(subagent.task), cwd: session?.agent?.cwd ?? listed?.cwd ?? tab.cwd });
    } else {
      this.openForkChoice(tab, file, undefined, { title: tab.title, cwd: tab.cwd });
    }
  }

  /**
   * Choosing the folder a session is forked into: the choice of a new session's folder under its own
   * heading — /fork's copy, browsing the session's own folder first, or (`gone`) that the session's
   * folder is gone and it goes on only forked, in its tab's place. `origin`: the session copied, its
   * name and folder (the tab's own, or a subagent's shown in it).
   */
  private openForkChoice(tab: Tab, file: string, gone: string | undefined, origin: { title: string; cwd: string }): void {
    if (gone !== undefined) {
      this.openFolderChoice(tab.hub, `${gone} is gone: fork ${origin.title} into`, async (path) => {
        await this.forkInto(tab, file, path, "replace", origin.title);
      });
    } else {
      this.openFolderChoice(
        tab.hub,
        `Copy ${origin.title} to`,
        async (path) => {
          await this.forkInto(tab, file, path, "copy", origin.title);
        },
        origin.cwd,
      );
    }
  }

  /**
   * A session forked into `cwd` on its hub (session_fork: the library's fork, as `pi --fork`), its
   * agent started on it. `copy` (/fork): the fork, named `‹name› fork`, is a new tab right after the
   * original, which stays as it is with its draft. `replace` (its folder gone): the fork takes the
   * original's place among the tabs with its draft; the original stays on its hub, out of the tabs.
   * `title`: the original's name.
   */
  private async forkInto(tab: Tab, file: string, cwd: string, mode: "copy" | "replace", title: string): Promise<void> {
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
          await this.applySessionName({ node: tab.hub, agent: agent.id, text: `${title} fork` });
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

  /**
   * The mode the editor shows for `text`: the run's while the active session runs, else what the
   * text asks for (a leading `!` asks for BUILD). UIs call it as the text changes.
   */
  editorMode(text: string): RunMode {
    return editorModeOf(this.shownSession(), modeOfText(text).mode);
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
      // ticking already (the change it makes asks for the next), or nothing goes by time
    }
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
  private takeLinks(): void {
    const shown = this.shownModel();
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
  }

  private terminalShown: TerminalModel | undefined;

  /** The active tab's terminal when it is shown; the one shown before (another tab's, a hidden one) stops coming here. */
  private followTerminal(): void {
    const tab = this.activeTab();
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
  }

  /** A text the shown session's agent asked into the editor goes there, once. */
  private takeAgentText(): void {
    const agent = this.shownModel();
    if (agent !== undefined && agent.editorText !== undefined && agent.editorTextSeq !== this.agentPrefillSeen.get(agent)) {
      this.agentPrefillSeen.set(agent, agent.editorTextSeq);
      this.setEditorText(agent.editorText);
    } else {
      // nothing new from the agent
    }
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
      case "/panel":
        this.openPanelNamed(rest);
        return true;
      case "/tree":
        await this.treePicker();
        return true;
      case "/fork":
        this.forkActive();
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
      case "/files":
        this.openFiles();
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

  /** The session shown as an HTML page (pi's export), written on its hub; the app downloads it. */
  private async exportSession(outputPath: string | undefined): Promise<void> {
    const target = this.sessionAgent();
    if (target === undefined) {
      this.notify("warning", "no session to export");
    } else {
      try {
        const { path } = await this.client.connection(target.hub).call<{ path: string }>(target.agentId, { type: "export_html", ...(outputPath !== undefined ? { outputPath } : {}) });
        if (this.offerFile !== undefined) {
          this.offerFile(target.hub, path);
        } else {
          this.notify("info", `exported to ${path}${target.hub !== this.client.home ? ` on ${target.hub}` : ""}`);
        }
      } catch (error) {
        this.notify("error", `export: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** Told when what the files' rows say may have changed (a file found changed or gone). */
  onFilesChanged(listener: () => void): () => void {
    return this.files?.onChange(listener) ?? (() => undefined);
  }

  /** The actions a file's row of the session shown has in this client (none: no files' actions here). */
  fileActions(): readonly FileAction[] {
    const tab = this.activeTab();
    return tab !== undefined && this.files !== undefined ? this.files.actionsOf(tab.hub) : [];
  }

  /** What a file's row of the session shown says beside its actions. */
  fileDrift(card: ShownCard): FileDrift | undefined {
    const tab = this.activeTab();
    return tab !== undefined ? this.files?.driftOf(tab.hub, card) : undefined;
  }

  /** An action on a file shown in the session shown (its row's button, `/files`): what it did told. */
  fileAction(card: ShownCard, action: FileAction): void {
    const tab = this.activeTab();
    if (tab === undefined || this.files === undefined) {
      this.notify("warning", "no files' actions here");
    } else {
      void this.files.act(tab.hub, tab.sessionId, card, action).then(
        (said) => (said !== undefined ? this.notify("info", said) : undefined),
        (error: unknown) => this.notify("error", `${action}: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
  }

  /** `/files`: the files shown in the session, the last first; then the chosen one's actions. */
  private openFiles(): void {
    const tab = this.activeTab();
    const cards = tab !== undefined ? (this.files?.cardsOf(tab.hub, tab.sessionId) ?? []) : [];
    if (tab === undefined || this.files === undefined) {
      this.notify("warning", "no files' actions here");
    } else if (cards.length === 0) {
      this.notify("info", "no file shown in this session");
    } else {
      this.openPicker({
        id: "files",
        title: "Files shown in this session",
        items: cards.map((card, index) => ({ value: String(index), label: card.file.name, description: `${formatSize(card.file.size)} · ${card.file.path}` })),
        choose: (value) => {
          const card = cards[Number(value)];
          if (card !== undefined) {
            this.openPicker({
              id: "file-actions",
              title: card.file.name,
              items: this.fileActions().map((action) => ({ value: action, label: action })),
              choose: (action) => this.fileAction(card, action as FileAction),
            });
          } else {
            // a row of no file
          }
        },
      });
    }
  }

  /** Completions of `/commands`: the client's own and the session shown's (its extensions', skills', prompts'). */
  async commands(): Promise<{ name: string; description?: string }[]> {
    const target = this.sessionAgent();
    const own = CLIENT_COMMANDS;
    if (target === undefined) {
      return own;
    } else {
      const { commands } = await this.client.connection(target.hub).call<{ commands: { name: string; description?: string }[] }>(target.agentId, { type: "get_commands" });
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
      arguments: (command) => (command === "panel" ? Object.entries(PANEL_ROWS).map(([value, row]) => ({ value, label: value, description: row.description })) : []),
      files: (prefix) =>
        counted(
          (async () => {
            const target = this.sessionAgent();
            if (target === undefined) {
              return []; // no session to complete in
            } else {
              return (await this.client.connection(target.hub).call<{ items: string[] }>(target.agentId, { type: "harness_complete", kind: "file", prefix }).catch(() => ({ items: [] }))).items;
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
   * The session's tree (pi's /tree) as a list in the editor's place: choosing an entry moves the
   * session there; a user message comes back to the editor to edit and send again.
   */
  async treePicker(): Promise<void> {
    const target = this.sessionAgent();
    if (target === undefined) {
      this.notify("warning", "no session here");
    } else {
      const api = this.client.connection(target.hub);
      const agentId = target.agentId;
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

  /** The output of the task shown in the main area, refreshed while it is shown. */
  private followTask(target: TaskTarget | undefined): void {
    const shown = target !== undefined ? `${target.key}/${target.agentId}${target.tty !== undefined ? "/tty" : ""}` : undefined;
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
      // a task in a terminal shown before stops coming here; taken over, it is given back
      this.ttyShown?.terminal.detach();
      this.ttyShown = undefined;
      this.captured = undefined;
      if (target === undefined) {
        // the main area shows no task, or its session's agent is not up yet
      } else if (target.tty !== undefined) {
        // its screen and its changes come as the session terminal's do: the view opens it
        this.ttyShown = { key: target.key, terminal: this.client.ttyTerminal(target.hub, target.agentId, target.taskId, target.tty.cwd) };
      } else {
        void this.pollTask(target);
      }
    }
  }

  /** The task in a terminal shown, and the one the operator took over (its taskKey): their keys and clicks its program's. */
  private ttyShown: { key: string; terminal: TerminalModel } | undefined;
  private captured: string | undefined;

  /** Whether the operator holds a task in a terminal now (read at each key, before the window draws it). */
  get taskCaptured(): boolean {
    return this.captured !== undefined;
  }

  /** The operator takes the task in a terminal shown over (a click on it, its key), or gives it back. */
  takeTask(take: boolean): void {
    const next = take && this.ttyShown !== undefined ? this.ttyShown.key : undefined;
    if (next !== this.captured) {
      this.captured = next;
      this.client.changed();
    } else {
      // so already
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
        if (output.text !== "" || output.offset !== known.next || known.failed === true) {
          // an offset other than ours (the log shorter than what was read), or a refusal shown before: the text starts again there
          const text = (output.offset === known.next && known.failed !== true ? known.text : "") + output.text;
          const kept = text.length > TASK_OUTPUT_KEPT ? keptLines(text.slice(text.length - TASK_OUTPUT_KEPT)) : text;
          this.taskOutputs.set(target.key, { text: kept, shown: stampedTerminalText(kept), next: output.next });
          this.client.changed();
        } else {
          // nothing new
        }
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        this.taskOutputs.set(target.key, { text: "", shown: text, next: 0, failed: true });
      }
      if (this.taskShown === shown) {
        this.taskTimer = this.clock.setTimeout(() => void this.pollTask(target), TASK_OUTPUT_MS);
      } else {
        // the view moved on
      }
    }
  }

  /* ----- the session's search (search.ts) ----- */

  /** The session shown's model, as the screen shows it. */
  private shownModel(): AgentModel | undefined {
    return this.shownSession()?.model;
  }

  /** The session the window shows and the tab that frames it (screen.ts shownSessionOf). */
  shownSession(): ShownSession | undefined {
    return shownSessionOf({ client: this.client, shown: this.shown, views: this.views }, this.tabs());
  }

  /** The agent of the session shown (the tab's own, or a subagent's), where every call of the session goes. */
  private sessionAgent(): { hub: string; agentId: string } | undefined {
    const session = this.shownSession();
    return session?.agent !== undefined ? { hub: session.key.hub, agentId: session.agent.id } : undefined;
  }

  /** The search under way for a model: its query at the window's revision (one at a time each). */
  private readonly finding = new WeakMap<AgentModel, string>();

  /**
   * A query's matches on the shown session's branch, made by its source (the store's search) when
   * the model has none for this query at its window's revision; they come into the model.
   */
  private findMatches(model: AgentModel | undefined, query: string): void {
    const source = model !== undefined ? this.client.sourceOf(model) : undefined;
    const asked = model !== undefined ? `${String(model.revision)}\u0000${query}` : "";
    if (model === undefined || source === undefined) {
      return; // nothing to search
    } else if ((model.found?.query === query && model.found.revision === model.revision) || this.finding.get(model) === asked) {
      return; // made for this query and revision, or being made
    } else {
      const revision = model.revision;
      this.finding.set(model, asked);
      try {
        whenAnswered(source.search(matcherOf(query)), (matches) => {
          if (this.finding.get(model) === asked) {
            this.finding.delete(model);
          } else {
            // another search was asked meanwhile: this one still stands until it comes
          }
          model.setFound({ query, revision, matches });
        });
      } catch (error) {
        this.finding.delete(model);
        this.notify("error", `the search: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /* ----- the windows of the transcripts shown ----- */

  /** What each view of a model showed as its UI last told (see), and those whose window is to follow it. */
  private readonly sights = new WeakMap<AgentModel, Sight>();
  private readonly sightsDue = new Set<AgentModel>();

  /**
   * What a view of a model shows now, in places on its branch (a UI tells it as the view moves, and
   * when a view of it is made): its window follows it, in the reaction (followWindows).
   */
  see(model: AgentModel, sight: Sight): void {
    if (sameSight(this.sights.get(model), sight) && model.windowHeld) {
      return; // told already
    } else {
      this.sights.set(model, sight);
      this.sightsDue.add(model);
      this.client.changed();
    }
  }

  /** The models' windows moved to what their views show (the client keeps a few). */
  private followWindows(): void {
    for (const model of [...this.sightsDue]) {
      this.sightsDue.delete(model);
      const sight = this.sights.get(model);
      if (sight !== undefined) {
        this.client.wantWindow(model, sight);
      } else {
        // never told
      }
    }
  }

  /** The search open on the session shown keeps a current match: the first one that appears, another when its own is gone (searchStart). */
  private startSearch(): void {
    const state = this.searchState;
    const session = this.shownSession();
    this.followSearched(state !== undefined && session !== undefined && sameTab(state.session, session.key) ? session.model : undefined);
    if (state === undefined || session === undefined || !sameTab(state.session, session.key)) {
      return; // no search open on what is shown
    } else {
      const model = this.shownModel();
      this.findMatches(model, state.query);
      const start = searchStart(state, model);
      if (start.moved) {
        this.searchState = { ...state, current: start.to, center: state.center + 1 };
      } else {
        // it stands where it is
      }
    }
  }

  /** The source a search is open on: drawn as its journal is read (its matches follow); the one before let go. */
  private searched: TranscriptSource | undefined;

  private followSearched(model: AgentModel | undefined): void {
    const source = model !== undefined ? this.client.sourceOf(model) : undefined;
    if (source === this.searched) {
      return; // as it is
    } else {
      this.searched?.searching(false);
      source?.searching(true);
      this.searched = source;
    }
  }

  /**
   * Opens the search on the session shown, the view's place remembered (Esc returns there); the
   * last query is in its field.
   */
  openSearch(): void {
    const session = this.shownSession();
    if (session === undefined) {
      return; // no session to search
    } else {
      const origin = this.view(session.key).scroll;
      // where the view was, on the branch (the end it followed: past every match)
      const originAt = origin === "follow" ? undefined : session.model?.positionOf(origin.key);
      this.searchState = { session: session.key, query: "", current: undefined, origin, originAt, wrapped: false, center: 0 };
      // the whole session is searched: while the search is open, all of it is read first (attention)
      this.setSearch(this.lastQuery);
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
      const model = this.shownModel();
      this.findMatches(model, query);
      const matches = matchesOf(model, query);
      const current = matches.keys[startingMatch(matches, state.originAt)];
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
      const keys = matchesOf(this.shownModel(), state.query).keys;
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
      const open = this.view(state.session).open ?? [];
      if (state.current !== undefined && !open.includes(state.current)) {
        this.updateView(state.session, { open: [...open, state.current] });
      } else {
        // nothing to keep open
      }
      this.client.changed();
    } else if (how === "back") {
      this.updateView(state.session, { scroll: state.origin });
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

  /** What the panel shows and where its cursor is, and the hub it was opened on. */
  private readonly panelState = new PanelState();

  /**
   * Opens the panel on a row: its tab, the cursor on it, on `hub` when one is named (the active
   * session's otherwise). A row not there now leaves the first of its section, and is told.
   */
  openPanel(target: PanelId, options: { hub?: string } = {}): void {
    this.panelState.hub = options.hub;
    const sections = this.panel();
    // an update underway has its phases in the place of its start: the switch is what it comes to
    const underway = target === "update" && !sections.some((section) => section.items.some((item) => item.id === "update"));
    if (!this.panelState.open(underway ? "update.switch" : target, sections)) {
      this.notify("info", `${target}: not there now`);
    } else {
      // on its row
    }
    this.showPanel();
  }

  /** Ctrl+\ after the panel was open in this window: the last tab, on its row, on the active session's hub. */
  private reopenPanel(): void {
    this.panelState.hub = undefined;
    this.panelState.said = undefined;
    this.showPanel();
  }

  /** The panel over the window, its hub asked for what it does not tell by itself. */
  private showPanel(): void {
    this.overlays = [...this.overlays.filter((overlay) => overlay !== "panel"), "panel"];
    const hub = this.panelHub();
    if (hub !== undefined && this.client.connections.has(hub)) {
      // what the hub does not tell by itself (when a device was last seen)
      this.client.askStatus(hub, "hub_status", {}).catch((error: unknown) => this.client.log.warn("hub_status_failed", { hub, error: error instanceof Error ? error.message : String(error) }));
    } else {
      // no hub to ask: its rows wait
    }
    this.checkPermissions();
    this.client.changed();
  }

  /** /panel <item>: on the item; without one, as the panel's key. */
  private openPanelNamed(name: string): void {
    const row = name === "" ? "madness" : panelRowNamed(name);
    if (name === "" && this.panelState.remembered) {
      this.reopenPanel();
    } else if (row !== undefined && CHOICE_SECTIONS.has(row as PanelRowId)) {
      // on the choice made (the session's set, the theme, ...); none made: the section's first, told
      const section = this.panel().find((candidate) => candidate.id === sectionOf(row));
      const chosen = section?.items.find((item) => item.kind === "radio" && item.on)?.id;
      this.openPanel(chosen ?? row);
    } else if (row !== undefined && row.startsWith(PERMISSIONS_ROW)) {
      void this.openPermissionRow(row);
    } else if (row !== undefined) {
      this.openPanel(row);
    } else {
      this.notify("warning", `/panel ${name}: no such row (${Object.keys(PANEL_ROWS).join(", ")})`);
    }
  }

  /** /panel permissions.<…>: on the row once the hub checked them again (a permission asked during work shows only then). */
  private async openPermissionRow(row: PanelId): Promise<void> {
    const hub = this.panelHub();
    if (hub !== undefined && this.client.connections.has(hub)) {
      await this.client.askStatus(hub, "permissions_check", {}).catch((error: unknown) => this.client.log.warn("permissions_check_failed", { hub, error: error instanceof Error ? error.message : String(error) }));
    } else {
      // no hub to ask: the panel says the row is not there
    }
    this.openPanel(row);
  }

  /** The panel as a client draws it. */
  panelView(): PanelView {
    const sections = this.panel();
    const hub = this.panelHub();
    const asks = hub !== undefined ? updateAsks(this.client.hubStatus(hub)) : undefined;
    return {
      tabs: PANEL_TABS.map((tab) => (tab.id === "update" && asks !== undefined ? { ...tab, tone: asks } : { ...tab })),
      tab: this.panelState.tab,
      cursor: this.panelState.cursor(sections),
      sections: sections.filter((section) => section.tab === this.panelState.tab),
    };
  }

  /** ↑/↓ in the panel: the open tab's row beside. */
  movePanel(delta: 1 | -1): void {
    this.leaveRow(() => this.panelState.move(delta, this.panel()));
  }

  /** ←/→ in the panel: the tab beside, on its own row. */
  turnPanel(delta: 1 | -1): void {
    this.leaveRow(() => this.panelState.turn(delta));
    this.checkPermissions();
  }

  /** A tab chosen by the pointer: on its own row. */
  showPanelTab(tab: PanelTab): void {
    const shown = this.panelState.tab;
    this.leaveRow(() => this.panelState.show(tab));
    if (tab !== shown) {
      this.checkPermissions();
    } else {
      // open already: checked as it opened
    }
  }

  /** The cursor onto a row of the open tab (the pointer over it, a client's focus). */
  selectPanel(cursor: PanelCursor): void {
    if (cursor !== this.panelState.cursor(this.panel())) {
      this.leaveRow(() => this.panelState.select(cursor));
    } else {
      // there already
    }
  }

  /** The cursor leaves its row: a session's name being typed there applies now. */
  private leaveRow(go: () => void): void {
    void this.commitSessionName();
    go();
    this.client.changed();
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
      this.closeOverlay(kind);
    } else if (kind === "panel" && this.panelState.remembered) {
      this.reopenPanel();
    } else if (kind === "panel") {
      this.openPanel("madness");
    } else {
      this.overlays = [...this.overlays, kind];
      this.client.changed();
    }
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
      this.closeOverlay(this.overlays.at(-1) as OverlayKind);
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
   * Every section of the harness panel, by its tab (panel.ts): the session's switches and name, its
   * hub's settings, the hub's update. The same rows and order in every UI; a row that cannot change
   * now, the session's ones without a session among them, is there, dim.
   */
  panel(): PanelSection[] {
    // the session's rows are the session shown's: the tab's own, or a subagent's shown in it
    const shown = this.shownSession();
    const model = shown?.agent !== undefined ? shown.model : undefined;
    const placeholder = shown?.subagent !== undefined ? taskLabel(shown.subagent.task) : (shown?.tab.title ?? "");
    const state = model?.state;
    const session = state !== undefined ? {} : NO_SESSION;
    const hub = this.panelHub();
    const status = hub !== undefined ? this.client.hubStatus(hub) : undefined;
    const sections: PanelSection[] = [
      { id: "mode", tab: "session", title: "mode", items: [{ kind: "toggle", id: "madness", label: "madness", tone: "error", on: state?.madness ?? false, ...session }] },
      {
        id: "session",
        tab: "session",
        title: "session",
        items: [{ kind: "text", id: "name", label: "name", value: this.nameDraft?.text ?? model?.session?.sessionName ?? "", placeholder, ...session }],
      },
      ...uiSections(this.ownUiRows(), this.uiRows()),
      {
        id: "hub",
        tab: "hub",
        title: `hub · ${hub ?? "no hub"}`,
        items: [
          this.keepAwakeRow(),
          this.commandLogsRow(),
          { kind: "action", id: "logs", label: "logs", hint: "hub events" },
          { kind: "action", id: "restart", label: "restart hub", hint: "stops agents" },
        ],
      },
      this.lendingSection(),
      { id: "proxy", tab: "hub", title: "providers proxy", items: proxyRows(status) },
      { id: "network", tab: "hub", title: "network", items: networkRows(status) },
      { id: "devices", tab: "hub", title: "devices", items: deviceRows(status, this.clock.now()) },
      this.magicContextSection(state !== undefined && shown !== undefined ? { ...shown.key, agent: shown.agent } : undefined),
      // the hub's machine's macOS permissions: only where it tells them (macOS)
      ...(status?.permissions !== undefined ? [{ id: "permissions" as const, tab: "hub" as const, title: "permissions", items: permissionRows(status.permissions) }] : []),
      { id: "advanced", tab: "hub", title: "advanced", items: [this.lspRow(), this.thinkingTitlesRow(), secretsRow(status)] },
      this.updateSection(state !== undefined),
    ];
    const said = this.panelState.said;
    return said === undefined
      ? sections
      : sections.map((section) => ({ ...section, items: section.items.map((item) => (item.id === said.id ? { ...item, under: [...(item.under ?? []), said.note] } : item)) }));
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
      id: "update",
      tab: "update",
      title: `update · ${hub ?? "no hub"}`,
      items: [
        { kind: "action", id: "dependencies", label: "dependencies", hint: withSession ? "versions" : "no session", ...(withSession ? {} : { disabled: true, why: NO_SESSION.why }) },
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

  /** magic-context's settings, as the session's agent last told them (`harness_mc_get`), by session. */
  private readonly magicContext = new Map<string, MagicContextView | "loading">();

  /**
   * MAGIC CONTEXT: the historian's model (live); harness's magic-context runs live compaction alone,
   * nothing else of it to set. A model the project's file has is the project's: disabled, noted
   * `project`. Until the agent tells it, the row waits disabled; so it is without a session.
   */
  private magicContextSection(tab: AgentSession | undefined): PanelSection {
    const key = tab !== undefined ? `${tab.hub}/${tab.sessionId}` : "";
    const view = this.magicContext.get(key);
    if (tab !== undefined && view === undefined) {
      this.magicContext.set(key, "loading");
      void this.loadMagicContext(tab);
    } else {
      // told, or being asked
    }
    const known = view !== undefined && view !== "loading" ? view : undefined;
    const project = (source: MagicContextSource | undefined): { note?: string; why?: string } =>
      tab === undefined ? { note: NO_SESSION.note, why: NO_SESSION.why } : source === "project" ? { note: "project", why: "the project sets it (.cortexkit/magic-context.jsonc)" } : {};
    return {
      id: "mc",
      tab: "hub",
      title: "magic context",
      items: [
        { kind: "value", id: "mc.historian", label: "historian", ...modelValue(known?.historian), disabled: known === undefined || known.historian.source === "project", ...project(known?.historian.source) },
      ],
    };
  }

  private async loadMagicContext(tab: AgentSession): Promise<void> {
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

  /** Settings an agent wrote changed on a hub: what the panel shows of them is asked again (magic-context's, of every session there). */
  private settingsChanged(hub: string, group: string): void {
    if (group === "magic-context") {
      for (const key of [...this.magicContext.keys()]) {
        if (key.startsWith(`${hub}/`)) {
          this.magicContext.delete(key);
        } else {
          // another hub's sessions
        }
      }
    } else {
      // the defaults and the library's settings: the panel reads them as it opens a list of them
    }
  }

  /** A magic-context setting through the session's agent; the panel shows what the file says now. */
  private async setMagicContext(tab: AgentSession & { agent: HubAgent }, setting: MagicContextSetting): Promise<void> {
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
   * The client's keys: the global actions' own, with the overrides of its settings (`keys.*`).
   */
  keymap(): Keymap {
    return keymapOf(this.client.ui.values);
  }

  /** An override of the settings left out is told once in the status line. */
  private sayKeyProblems(): void {
    const keymap = this.keymap();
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
  }

  /** How the UI acts on an action chosen in the panel (its own act: quitting, sending, the strip, the rest the workbench's). */
  uiAct: ((action: ActionId) => Promise<void> | void) | undefined;

  /** The hub the panel's HUB and UPDATE act on: the one it was opened on, else the active session's, else the home one. */
  private panelHub(): string | undefined {
    return this.panelState.hub ?? this.activeTab()?.hub ?? this.client.home;
  }

  /** The session name being typed in the panel, and where it goes. */
  private nameDraft: { node: string; agent: string; text: string; timer: unknown } | undefined;

  /** The panel's name field changed: the session gets the name NAME_APPLY_MS after the last change. */
  editSessionName(text: string): void {
    const target = this.sessionAgent();
    if (target === undefined) {
      return;
    } else {
      if (this.nameDraft !== undefined) {
        this.clock.clearTimeout(this.nameDraft.timer);
      } else {
        // the first change of this edit
      }
      const draft = { node: target.hub, agent: target.agentId, text, timer: undefined as unknown };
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
   * Applies a panel row. True when the panel stays open (a toggle, a value or a state: the change
   * shows in it), false when it closes first (an action: what it shows is not under the panel).
   */
  async applyPanel(id: PanelId): Promise<boolean> {
    const item = this.panel()
      .flatMap((section) => section.items)
      .find((candidate) => candidate.id === id);
    this.panelState.said = undefined;
    if (item === undefined) {
      this.notify("warning", `${id}: not here now`);
      return true;
    } else if (item.disabled === true) {
      // it cannot change now: its look says so, and Enter says why where there is more to say
      if (item.why !== undefined) {
        this.notify("info", `${item.label}: ${item.why}`);
      } else {
        // its look is all
      }
      return true;
    } else if (item.kind === "action" || id === "mc.historian") {
      // an action, or a list to choose from: what opens is not under the panel
      await this.commitSessionName();
      this.closeOverlay("panel");
      await this.choosePanel(id);
      return false;
    } else if (item.kind === "text" || item.kind === "field") {
      return true; // a field takes typing, not applying
    } else {
      await this.choosePanel(id);
      return true;
    }
  }

  /** Enter in a field of the panel: what it holds goes to this client's settings or to the hub; refused, why shows under it. */
  async submitPanelField(id: PanelId, typed: string): Promise<void> {
    const ui = this.uiRow(id);
    if (ui !== undefined) {
      await this.changeUi(id, () => ui.apply(typed));
    } else {
      await this.submitHubField(id, typed.trim());
    }
  }

  /** A field of the hub's settings applied. */
  private async submitHubField(id: PanelId, value: string): Promise<void> {
    await this.changeHub(id, async (hub) => {
      switch (id) {
        case "network.listen":
          await this.client.askStatus(hub, "hub_network_set", { listen: value });
          break;
        case "network.url":
          await this.client.askStatus(hub, "hub_network_set", { url: value });
          break;
        case "command.logs.days":
          // nothing typed: its default again
          await this.client.connection(hub).request("settings_set", { key: "commands.logRetentionDays", value: value === "" ? undefined : wholeNumber(value, 1) });
          break;
        case "proxy.address":
          // credentials are never typed on a screen: an address with them goes through stdin
          if (hasCredentials(value) || this.client.hubStatus(hub)?.providerProxy.credentials === true) {
            throw new Error(`an address with a password or token is changed by ${PROXY_WITH_CREDENTIALS}`);
          } else {
            await this.client.askStatus(hub, "hub_provider_proxy_set", { url: value });
          }
          break;
        case "proxy.direct":
          if (value !== "") {
            await this.changeDirect(hub, { add: value });
          } else {
            // nothing typed
          }
          break;
        default:
          if (id.startsWith("direct:")) {
            const host = id.slice("direct:".length);
            await this.changeDirect(hub, { remove: host, ...(value !== "" ? { add: value } : {}) });
          } else {
            throw new Error(`panel row ${id} is no field of the hub`);
          }
      }
    });
  }

  /** A host into the proxy's direct list, or out of it: the cursor goes to it, or to the field for the next. */
  private async changeDirect(hub: string, change: { add?: string; remove?: string }): Promise<void> {
    const before = this.client.hubStatus(hub)?.providerProxy.direct ?? [];
    await this.client.askStatus(hub, "hub_provider_proxy_set", { direct: change });
    const added = this.client.hubStatus(hub)?.providerProxy.direct?.find((host) => !before.includes(host));
    this.panelState.select(added !== undefined ? `direct:${added}` : "proxy.direct");
  }

  /** The rows of the UI tab: every client's, then this kind of client's own. */
  private ownUiRows(): UiRow[] {
    return ownUiRows({ ui: this.client.ui, themes: this.themes(), openKeys: () => this.openKeysDialog() });
  }

  /** A row of the UI tab by its id, as the settings are now. */
  private uiRow(id: PanelId): UiRow | undefined {
    return [...this.ownUiRows(), ...this.uiRows()].find((row) => row.item.id === id);
  }

  /** A change of this client's settings from the UI tab: refused, why shows under its row. */
  private async changeUi(id: PanelId, change: () => void | Promise<void>): Promise<void> {
    this.panelState.said = undefined;
    try {
      await change();
    } catch (error) {
      this.panelState.said = { id, note: { text: error instanceof Error ? error.message : String(error), tone: "error" } };
    }
    this.client.changed();
  }

  /** A change of the panel hub's settings: refused, why shows under its row; what it says (where it opened), too. */
  private async changeHub(id: PanelId, change: (hub: string) => Promise<PanelNote | void>): Promise<void> {
    const hub = this.panelHub();
    this.panelState.said = undefined;
    if (hub === undefined || !this.client.connections.has(hub)) {
      this.panelState.said = { id, note: { text: hub === undefined ? "no hub" : `hub ${hub} is not connected`, tone: "error" } };
    } else {
      try {
        const note = await change(hub);
        this.panelState.said = note !== undefined ? { id, note } : undefined;
      } catch (error) {
        this.panelState.said = { id, note: { text: error instanceof Error ? error.message : String(error), tone: "error" } };
      }
    }
    this.client.changed();
  }

  /**
   * Enter on a permission: asked for on the hub's machine, where it is granted, whatever machine the
   * window is on — its question, or its System Settings pane, said under the row.
   */
  private async requestPermission(id: PanelId): Promise<void> {
    await this.changeHub(id, async (hub) => {
      const permission = this.client.hubStatus(hub)?.permissions?.find((candidate) => permissionRowId(candidate) === id);
      if (permission === undefined) {
        throw new Error("not there now");
      } else {
        const way = requestWay(permission);
        await this.client.askStatus(hub, "permissions_request", { service: permission.service, ...(permission.target !== undefined ? { target: permission.target } : {}) });
        return way === "settings" ? { text: `System Settings opened on ${this.client.machine(hub) ?? hub}` } : undefined;
      }
    });
  }

  /** The HUB tab opened: its hub checks its permissions again (what was granted in System Settings shows). */
  private checkPermissions(): void {
    const hub = this.panelHub();
    if (this.panelState.tab === "hub" && hub !== undefined && this.client.connections.has(hub)) {
      this.client.askStatus(hub, "permissions_check", {}).catch((error: unknown) => this.client.log.warn("permissions_check_failed", { hub, error: error instanceof Error ? error.message : String(error) }));
    } else {
      // another tab, or no hub to ask
    }
  }

  /** A device of the panel's hub, or adding one, in the editor's place. */
  private openHubDialog(screen: HubDialogScreen): void {
    const hub = this.panelHub();
    if (hub === undefined || !this.client.connections.has(hub)) {
      this.notify("warning", hub === undefined ? "no hub" : `hub ${hub} is not connected`);
    } else {
      const api = (): HubApi => this.client.connection(hub);
      const close = (): void => {
        this.hubDialog = undefined;
        this.client.changed();
      };
      this.hubDialog = new HubDialog(hub, screen, {
        status: () => this.client.hubStatus(hub),
        pair: (device) => api().request("device_pair", device !== undefined ? { name: device } : {}),
        rename: (device, to) => this.client.askStatus(hub, "device_rename", { name: device, to }),
        revoke: (device) => this.client.askStatus(hub, "device_revoke", { name: device }),
        copy: (text) => this.copyText(text),
        now: () => this.clock.now(),
        changed: () => this.client.changed(),
        notify: (message) => this.notify("info", message),
        close,
        panel: (device) => {
          close();
          this.openPanel(device !== undefined ? `device:${device}` : "devices.add", { hub });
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

  /** The window's own machine's hub, while it is connected. */
  private homeHub(): string | undefined {
    return this.client.home !== undefined && this.client.connections.has(this.client.home) ? this.client.home : undefined;
  }

  /** The panel's hub when it is another machine's than the window's: the one this machine's servers may be lent to. */
  private lendingBorrower(): string | undefined {
    const home = this.homeHub();
    const hub = this.panelHub();
    return home !== undefined && hub !== undefined && hub !== home ? hub : undefined;
  }

  /**
   * LENDING: a row per MCP server of the window's machine (as its hub lists them), labelled by its
   * name alone (the section says what it is, a locked row's note shows whole), on while it is lent
   * to the panel's hub (`lend.<server>`). Nothing hidden: on the window's own machine's hub every
   * row is locked (`local`), a server its machine never lends is locked everywhere, with why; a
   * machine with none says so.
   */
  private lendingSection(): PanelSection {
    const home = this.homeHub();
    const servers = home !== undefined ? (this.client.hubStatus(home)?.mcpServers ?? []) : [];
    const borrower = this.lendingBorrower();
    const lent = borrower !== undefined ? lentTo(withheldSetting(this.client.ui), borrower, servers) : [];
    const items: PanelItem[] =
      servers.length === 0
        ? [{ kind: "value", id: LEND_ROW, label: "nothing to lend", value: "", disabled: true, why: "this machine has no MCP server to lend" }]
        : servers.map((server): PanelItem => {
            const row = { kind: "toggle", id: `${LEND_ROW}${server.name}`, label: server.name, tone: "success" } as const;
            if (borrower === undefined) {
              return { ...row, on: false, disabled: true, note: "local", why: "this hub is this machine's: its servers are its own" };
            } else {
              switch (server.lend) {
                case "yes":
                  return { ...row, on: lent.includes(server.name) };
                case "never":
                  return { ...row, on: false, disabled: true, note: "never lent", why: "its configuration on this machine never lends it (lend: false)" };
                case "address":
                  return { ...row, on: false, disabled: true, note: "never lent", why: "reached by its address, not through a window" };
                case "off":
                  return { ...row, on: false, disabled: true, note: "off here", why: "turned off on this machine (enabled: false)" };
                default:
                  throw new Error(`unknown lending of ${server.name}: ${String(server.lend satisfies never)}`);
              }
            }
          });
    return { id: "lending", tab: "hub", title: "lending", items };
  }

  /** The panel hub's keep-awake (hub/keep-awake.ts): on or off; held now; unavailable on its machine. */
  private keepAwakeRow(): PanelItem {
    const hub = this.panelHub();
    const status = hub !== undefined ? this.client.hubStatus(hub)?.keepAwake : undefined;
    if (status === undefined) {
      return { kind: "toggle", id: "keep.awake", label: "keep awake", tone: "success", on: false, disabled: true, note: "unknown", why: "its hub does not tell it" };
    } else if (!status.available) {
      return { kind: "toggle", id: "keep.awake", label: "keep awake", tone: "success", on: false, disabled: true, note: "unavailable", ...(status.reason !== undefined ? { why: status.reason } : {}) };
    } else {
      return { kind: "toggle", id: "keep.awake", label: "keep awake", tone: "success", on: status.enabled, ...(status.held ? { note: "held" } : {}) };
    }
  }

  /** The panel hub's days of its agents' commands' and tasks' logs (`commands.logRetentionDays`): set, or its default as the placeholder. */
  private commandLogsRow(): PanelItem {
    const hub = this.panelHub();
    const settings = hub !== undefined ? this.client.hubStatus(hub)?.settings : undefined;
    const row = { kind: "field", id: "command.logs.days", label: "command logs days", placeholder: String(COMMAND_LOG_RETENTION_DAYS) } as const;
    if (settings === undefined) {
      return { ...row, value: "", disabled: true, note: "unknown", why: "its hub does not tell it" };
    } else {
      const days = settings["commands.logRetentionDays"];
      return { ...row, value: typeof days === "number" ? String(days) : "" };
    }
  }

  /** The panel hub's agents' language servers (`agents.lsp`): on or off, from each session's next run. */
  private lspRow(): PanelItem {
    const hub = this.panelHub();
    const on = hub !== undefined ? this.client.hubStatus(hub)?.lsp : undefined;
    if (on === undefined) {
      return { kind: "toggle", id: "lsp", label: "lsp", tone: "success", on: false, disabled: true, note: "unknown", why: "its hub does not tell it" };
    } else {
      return { kind: "toggle", id: "lsp", label: "lsp", tone: "success", on };
    }
  }

  /** The panel hub's Claude's thinking titles (`agents.thinkingTitles`): on or off, from each session's next request. */
  private thinkingTitlesRow(): PanelItem {
    const hub = this.panelHub();
    const settings = hub !== undefined ? this.client.hubStatus(hub)?.settings : undefined;
    const row = { kind: "toggle", id: "thinking.titles", label: "thinking titles", tone: "success" } as const;
    if (settings === undefined) {
      return { ...row, on: false, disabled: true, note: "unknown", why: "its hub does not tell it" };
    } else {
      return { ...row, on: thinkingTitlesOn(settings) };
    }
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
        const rows = Object.keys(PANEL_ROWS).map((row) => ({ name: `panel ${row}`, source: "harness" }));
        return [...all
          .filter((command) => !NO_KEY_COMMANDS.has(command.name))
          .map((command) => ({ name: command.name, source: own.has(command.name) ? "harness" : (command.source ?? "") })), ...rows]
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
    this.closeSeparatorName(); // a command's key leaves the separator's name as it was
    if (CLIENT_COMMANDS.some((command) => command.name === name.split(" ")[0])) {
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
    // the session's rows act on the session shown: the tab's own, or a subagent's shown in it
    const shown = this.shownSession();
    const tab: AgentSession | undefined = shown !== undefined ? { ...shown.key, agent: shown.agent } : undefined;
    const agent = shown?.agent !== undefined ? shown.model : undefined;
    const ui = this.uiRow(value);
    if (ui !== undefined) {
      // this client's own: an action opens what it names (the panel closed), the rest applies here
      await (ui.item.kind === "action" ? ui.apply() : this.changeUi(value, () => ui.apply()));
    } else if (value === "update" || value.startsWith("update.")) {
      await this.applyUpdateRow(value as UpdateRowId);
    } else if (value.startsWith(PERMISSIONS_ROW)) {
      await this.requestPermission(value);
    } else if (value === "devices.add") {
      this.openHubDialog({ kind: "add" });
    } else if (value.startsWith("device:")) {
      this.openHubDialog({ kind: "device", name: value.slice("device:".length) });
    } else if (value === "proxy") {
      await this.changeHub(value, (hub) => this.client.askStatus(hub, "hub_provider_proxy_set", { enabled: this.client.hubStatus(hub)?.providerProxy.enabled !== true }));
    } else if (value === "proxy.browser") {
      await this.changeHub(value, (hub) => this.client.askStatus(hub, "hub_provider_proxy_set", { browser: this.client.hubStatus(hub)?.providerProxy.browser !== true }));
    } else if (value === "proxy.webrtc") {
      await this.changeHub(value, (hub) => this.client.askStatus(hub, "hub_provider_proxy_set", { webrtc: this.client.hubStatus(hub)?.providerProxy.webrtc !== true }));
    } else if (value === "network") {
      await this.changeHub(value, (hub) => this.client.askStatus(hub, "hub_network_set", { enabled: this.client.hubStatus(hub)?.network.enabled !== true }));
    } else if (value === "network.tls") {
      await this.changeHub(value, (hub) => this.client.askStatus(hub, "hub_network_set", { proxy: this.client.hubStatus(hub)?.network.proxy !== true }));
    } else if (value === "keep.awake") {
      const hub = this.panelHub();
      const status = hub !== undefined ? this.client.hubStatus(hub)?.keepAwake : undefined;
      if (hub !== undefined && status !== undefined) {
        await this.client.connection(hub).request("settings_set", { key: "hub.keepAwake", value: !status.enabled });
      } else {
        this.notify("info", "keep awake: this hub does not tell it");
      }
    } else if (value === "lsp") {
      const hub = this.panelHub();
      const on = hub !== undefined ? this.client.hubStatus(hub)?.lsp : undefined;
      if (hub !== undefined && on !== undefined) {
        await this.client.connection(hub).request("settings_set", { key: "agents.lsp", value: !on });
      } else {
        this.notify("info", "lsp: this hub does not tell it");
      }
    } else if (value === "thinking.titles") {
      const hub = this.panelHub();
      const settings = hub !== undefined ? this.client.hubStatus(hub)?.settings : undefined;
      if (hub !== undefined && settings !== undefined) {
        await this.client.connection(hub).request("settings_set", { key: "agents.thinkingTitles", value: !thinkingTitlesOn(settings) });
      } else {
        this.notify("info", "thinking titles: this hub does not tell it");
      }
    } else if (value.startsWith(LEND_ROW)) {
      // a server of this machine lent to the panel's hub, or withheld from it from now on
      const server = value.slice(LEND_ROW.length);
      const borrower = this.lendingBorrower();
      if (borrower !== undefined) {
        const current = withheldSetting(this.client.ui);
        const withheld = current[borrower] ?? [];
        await this.client.ui.set(WITHHELD_SETTING, { ...current, [borrower]: withheld.includes(server) ? withheld.filter((name) => name !== server) : [...withheld, server] });
      } else {
        this.notify("info", "this hub is this machine's: its servers are its own");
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
    } else if (value === "mc.historian") {
      const live = { ...tab, agent: tab.agent };
      const view = this.magicContext.get(`${tab.hub}/${tab.sessionId}`);
      try {
        const shown = view !== undefined && view !== "loading" ? view.historian : undefined;
        const initial = shown?.ref !== undefined ? `ref:${shown.ref}` : shown?.model;
        await this.pickModel(tab, "Historian model", { refs: true, current: shown?.thinking, ...(initial !== undefined ? { initial } : {}) }, async (choice) =>
          choice !== undefined ? this.setMagicContext(live, { key: "historian", choice }) : undefined,
        );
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
    this.closeSeparatorName(); // an action's key leaves the separator's name as it was
    const tab = this.activeTab();
    this.client.log.info("action", { action, ...(tab !== undefined ? { hub: tab.hub, session: tab.sessionId } : {}) });
    const agentId = tab?.agent?.id;
    // the session's own calls go to the session shown: the tab's own, or a subagent's shown in it
    const session = this.shownSession();
    const target = this.sessionAgent();
    const api = target !== undefined ? this.client.connections.get(target.hub) : undefined;
    const call = async (record: { type: string; [key: string]: unknown }): Promise<void> => {
      if (api !== undefined && target !== undefined) {
        await api.call(target.agentId, record);
      } else {
        this.notify("warning", this.noSession());
      }
    };
    try {
      switch (action) {
        case "tabs.next":
        case "tabs.prev": {
          const rows = sessionRowsOf(this.client, this.drafts, this.hubTabs(), this.hub());
          const target = cycledTab(rows, tab, action === "tabs.next");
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
          if ((await this.editQueue(tab, target)) === 0) {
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
          if (this.ttyShown !== undefined && this.ttyShown.key === shownTask(this.held())?.key) {
            // a task in a terminal shown: its key takes it over and gives it back
            this.takeTask(this.captured !== this.ttyShown.key);
          } else if (tab !== undefined) {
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
          if (session !== undefined) {
            this.updateView(session.key, { expanded: !this.view(session.key).expanded });
          } else {
            // no session
          }
          break;
        case "run.abort":
          if (!this.dismiss()) {
            // the queued messages come back into the field first: the run stopping does not take them
            await this.editQueue(tab, target);
            if (tab !== undefined && session?.subagent !== undefined) {
              // a subagent shown stops through its parent, which runs it: its run and its tasks, its end told
              if (session.subagent.task.endedAt === undefined) {
                await this.stopTask(session.subagent.item);
              } else {
                // its work is over: nothing runs to stop
              }
            } else {
              await call({ type: "abort" });
            }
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
    await this.ensureAgent(tab, "shown");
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
    await this.servedTab();
    // the session shown's: the tab's own (its agent waited for), or a subagent's
    const target = this.sessionAgent();
    if (target === undefined) {
      this.notify("warning", this.noSession());
    } else {
      try {
        await this.client.connection(target.hub).call(target.agentId, { type: "bash", command, excludeFromContext });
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
    const shown = this.shownSession();
    const tab: AgentSession | undefined = shown !== undefined ? { ...shown.key, agent: shown.agent } : undefined;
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
  private async pickModel(tab: AgentSession, title: string, options: ModelPickOptions, choose: (choice: ModelChoice | undefined, value: string) => Promise<void>): Promise<void> {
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
    const target = this.sessionAgent();
    if (target !== undefined) {
      await this.client
        .connection(target.hub)
        .call(target.agentId, record)
        .catch((error: unknown) => this.notify("error", error instanceof Error ? error.message : String(error)));
    } else {
      // the session is gone with its component
    }
  }

  async answer(interactionId: string, value: unknown): Promise<void> {
    const session = this.shownSession();
    const agent = session?.agent;
    if (session !== undefined && agent !== undefined) {
      // the session shown's own interaction, or one of its subagents'
      const hub = session.key.hub;
      const owner = [agent, ...descendantsOf(this.client, hub, agent.id)].find((candidate) =>
        this.client.full.get(agentKey(hub, candidate.id))?.interactions.some((request) => request.id === interactionId),
      );
      try {
        await this.client.connection(hub).call((owner ?? agent).id, { type: "harness_interaction_response", interactionId, answer: value });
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
      // the operator's own action: a crashed session starts too
      await this.ensureAgent(tab, "operator");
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
      // the subagent shown, or the one running in the foreground of the tab's session: the text goes
      // to it through its parent, which runs it (in its task's mode: subagent.ts send); a command's
      // view has no field: nothing of the operator goes to its input
      const foreground = agent?.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.facts.foreground === true && (candidate.state === "running" || candidate.state === "waiting"));
      const shown = this.shownSession()?.subagent?.task;
      const task = shown ?? (selected === "session" ? foreground : undefined);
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

  /** The window's tabs: every hub's, then its own sessions. */
  tabs(): Tab[] {
    return tabsOf(this.client, this.drafts);
  }

  /** The tab that frames what the window shows (its own session, or a subagent's); undefined while it shows a folder's choice, or nothing yet. */
  activeTab(): Tab | undefined {
    return activeTabOf(this.shown, this.tabs());
  }

  /** Whether the window shows this tab's session. */
  private isShown(tab: TabKey): boolean {
    const shown = this.shown;
    return shown?.kind === "session" && sameTab(shown.key, tab);
  }

  /** The items of a session: itself first, then its tasks of both kinds in one list (stripOrder). */
  items(tab: Tab, state: HarnessState | undefined): Item[] {
    return itemsOf(tab, state, this.tasksSeen.get(tab.sessionId), this.clock.now());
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
      if (tab?.agent === undefined) {
        // its agent is not running: it starts (a crashed one waits for the operator's input), the tab shows from what was loaded meanwhile
        void this.ensureAgent(tab, "shown");
      } else if (await this.followServed(tab.hub, tab.agent.id)) {
        this.markSeen(tab);
        this.showHelp(tab);
      } else {
        // it exited as it was followed: its exit tells the rest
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
  /** The hubs on which this window is the one the operator works in, by the connection it said so over (operatorActs). */
  private readonly activeOn = new Map<string, unknown>();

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
    const tab = this.activeTab();
    if (tab !== undefined) {
      this.draftSync.hold(tab); // its field shows it: held from here on
    } else {
      // no session shown
    }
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
   * The queued messages of the session shown (`session`: its agent, the tab's own or a subagent's)
   * back into the tab's field, before what is typed there, as pi's dequeue does; one the model took
   * meanwhile stays in the transcript, not here. Returns how many came back.
   */
  private async editQueue(tab: Tab | undefined, session: { hub: string; agentId: string } | undefined): Promise<number> {
    if (tab === undefined || session === undefined) {
      return 0; // no session: no queue
    } else {
      const { steering: queued } = await this.client.connection(session.hub).call<{ steering: string[] }>(session.agentId, { type: "clear_queue" });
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
    const changed = text !== this.draftSync.text(tab);
    this.draftSync.typed(tab, text);
    // a session whose agent crashed starts at the operator's first input in its field (a change of
    // its text: the field put to a synced draft or a prefill changes nothing, and starts nothing)
    const typedTo = changed && this.client.crashOf(tab.hub, tab.sessionId) !== undefined ? this.tabs().find((candidate) => sameTab(candidate, tab)) : undefined;
    if (typedTo !== undefined) {
      this.ensureAgent(typedTo, "operator").catch((error: unknown) => this.notify("error", `the session's agent did not start: ${error instanceof Error ? error.message : String(error)}`));
    } else {
      // no crash waits for this input
    }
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
   * The operator acts in this window (a key, a click): on every hub it is connected to it becomes the
   * window they work in, where what the machine's browser sends comes (one request a hub per
   * change of windows, and again after a reconnection).
   */
  operatorActs(): void {
    for (const [hub, connection] of this.client.connections) {
      if (this.activeOn.get(hub) !== connection) {
        this.activeOn.set(hub, connection);
        void connection.request("client_active", {}).catch((error: unknown) => {
          this.activeOn.delete(hub);
          this.client.log.warn("client_active_failed", { hub, error: error instanceof Error ? error.message : String(error) });
        });
      } else {
        // the window they work in there already
      }
    }
  }

  /**
   * What the operator sent from a hub's machine's browser: into the message of the session shown, at
   * its end — a text (a long one as a file, as a paste), an address, a file put with the session's
   * attachments (`@path`). Never sent. Without a session shown, the window says so.
   */
  private async browserSent(hub: string, items: BrowserItem[]): Promise<void> {
    const tab = this.activeTab();
    if (tab === undefined) {
      this.notify("warning", "open a session to send to");
    } else {
      try {
        const parts: string[] = [];
        for (const item of items) {
          parts.push(await this.sentText(hub, tab, item));
        }
        const addition = parts.filter((part) => part !== "").join(" ");
        const current = this.draftText(tab);
        this.replaceDraft(tab, `${current}${current === "" || /\s$/.test(current) ? "" : " "}${addition}`);
        this.client.log.info("browser_sent_taken", { hub, session: tab.sessionId, kinds: items.map((item) => item.kind) });
        if (items.some((item) => item.kind === "file" && item.cut === true)) {
          this.notify("warning", "the page was longer than a picture holds: cut");
        } else {
          // whole
        }
      } catch (error) {
        this.notify("error", `the browser's sending: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** One thing the browser sent, as the message's text. */
  private async sentText(hub: string, tab: TabKey, item: BrowserItem): Promise<string> {
    switch (item.kind) {
      case "text":
        return pastesAsFile(item.text) ? `@${await this.pasteFile(tab, item.text)}` : item.text;
      case "url":
        return item.url;
      case "file": {
        // kept by the browser's hub: put with the session's attachments there, or carried to the session's hub
        if (tab.hub === hub) {
          return `@${(await this.client.connection(hub).request("browser_item_attach", { id: item.id, session: tab.sessionId })).path}`;
        } else {
          const { name, base64 } = await this.client.connection(hub).request("browser_item_get", { id: item.id });
          return `@${(await this.client.connection(tab.hub).request("attachments_put", { session: tab.sessionId, name, base64 })).path}`;
        }
      }
      case "secret": {
        // its value from the browser's hub straight to the session's agent; the message names it alone
        const agent = this.tabs().find((candidate) => sameTab(candidate, tab))?.agent;
        if (agent === undefined) {
          throw new Error("the session's agent is not running: a secret is kept by it");
        } else {
          const { base64 } = await this.client.connection(hub).request("browser_item_get", { id: item.id });
          const value = new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
          const { name } = await this.client.connection(tab.hub).call<{ name: string }>(agent.id, { type: "harness_secret_give", name: item.name, value });
          return `$${name}`;
        }
      }
      default:
        throw new Error(`unknown item: ${JSON.stringify(item satisfies never)}`);
    }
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
   * Whether a session differs from a new one besides its draft: a message in its transcript, a name,
   * or a place other than a new one's (the end of its hub's first block). (A new session takes the
   * current defaults of model, thinking and modes: changing them there changes the defaults, so they
   * never tell it apart.)
   */
  private differs(tab: TabKey & { agent: HubAgent | undefined }): boolean {
    return this.marked(tab) || !atNewPlace(tab.sessionId, this.client.workspaces.get(tab.hub)?.entries ?? []);
  }

  /** Whether a session has a message in its transcript, or a name. */
  private marked(tab: TabKey & { agent: HubAgent | undefined }): boolean {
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
        const shared = tabsOfEntries(workspace.entries).some((candidate) => candidate.sessionId === tab.sessionId);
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
            this.drafts = tabsOfEntries(workspace.entries).some((candidate) => candidate.sessionId === tab.sessionId) ? this.drafts.filter((draft) => !sameTab(draft, record)) : this.drafts;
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
   * draft) at once, its agent starting meanwhile as any tab's does (`starting...`). The tab joins the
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
   * agent) started in the background, the tab saying `starting...` meanwhile.
   */
  private async agentFor(record: TabRecord, agent: AgentWait): Promise<void> {
    const started = this.ensureAgent(this.tabs().find((tab) => sameTab(tab, record)), "shown");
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

  /** The starts under way (`hub/sessionId`), each until it is done: one at a time per tab, what closing a tab and the busy reasons wait on. */
  private readonly starts = new Map<string, Promise<void>>();

  /** Tabs whose `agent_start` has not answered yet (`hub/sessionId`): `starting...` shows for them alone, its answer or failure ends it. */
  private readonly startsAsked = new Set<string>();

  /**
   * A tab whose agent is not running gets one, on its session file. A file never written (a session
   * with a draft and no message) starts a new session in its folder in the tab's place, the draft
   * going with it; a file that is gone takes its tab with it, and the status line says so. `cause`:
   * the tab shown (activated, opened) or the operator's own input; a session whose agent crashed
   * starts only by the operator's input, never by being shown (a crash started again by itself is a
   * loop of crashes).
   */
  async ensureAgent(tab: Tab | undefined, cause: StartCause): Promise<void> {
    const key = tab !== undefined ? `${tab.hub}/${tab.sessionId}` : "";
    const pending = this.starts.get(key);
    const crashed = tab !== undefined ? this.client.crashOf(tab.hub, tab.sessionId) : undefined;
    if (pending !== undefined) {
      await pending; // starting already: done when it is
    } else if (tab === undefined || tab.agent !== undefined || tab.unavailable !== undefined) {
      return; // nothing to start
    } else if (crashed !== undefined && cause === "shown") {
      // its line says so: the operator's first input starts it
      this.client.log.info("tab_start_withheld", { hub: tab.hub, session: tab.sessionId, reason: crashed });
    } else {
      const started = Promise.resolve().then(() => this.startAgent(tab, key));
      this.starts.set(key, started);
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
          this.openForkChoice(tab, tab.sessionFile, tab.cwd, { title: tab.title, cwd: tab.cwd });
        } else {
          this.notify("warning", `tab ${tab.title}: its folder ${tab.cwd} is gone; open it to fork it into another`);
        }
      } else {
        this.notify("error", `tab ${tab.title}: ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      this.starts.delete(key);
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
    if (model === undefined || tab.agent === undefined) {
      return; // no agent yet (it comes with it)
    } else if (!model.windowReady) {
      // whether it talked is read from the store: decided once its window is ready (decideHelp)
      this.helpPending.set(`${tab.hub}/${tab.sessionId}`, tab.agent.id);
    } else if (talked(model)) {
      return; // a conversation: the help is Ctrl+H's
    } else {
      model.setLocal(undefined, helpItems(`help:${tab.sessionId}`, this.keymap(), CLIENT_COMMANDS));
    }
  }

  /** An agent for a tab's session, on its file or (a new session) its id; the tab must find it. */
  private async startOn(tab: Tab, start: { sessionFile: string } | { cwd: string; sessionId: string }): Promise<void> {
    const key = `${tab.hub}/${tab.sessionId}`;
    // `starting...` from the first frame until the hub answers, whatever follows the answer
    this.startsAsked.add(key);
    this.client.changed();
    let agent: AgentInfo;
    try {
      ({ agent } = await this.client.connection(tab.hub).request("agent_start", start));
    } finally {
      this.startsAsked.delete(key);
      this.client.changed();
    }
    this.client.noteAgent(tab.hub, agent);
    this.client.log.info("tab_started", { hub: tab.hub, session: tab.sessionId, agent: agent.id, opened: agent.sessionId });
    this.expectAgent(tab, agent.id);
    if (!this.isShown(tab)) {
      // a tab in the background: followed when it is activated
    } else if (await this.followServed(tab.hub, agent.id)) {
      // the active tab's agent: followed, as activating a tab with one does
      const served = this.tabs().find((candidate) => sameTab(candidate, tab)) ?? tab;
      this.markSeen(served);
      this.showHelp(served);
    } else {
      // it exited as it was followed: its exit tells the rest
    }
  }

  /**
   * Follows the shown session's agent in full: true once followed; false when the agent exited before
   * its follow was done (agent_gone) — its exit tells what follows (a crash's line, or nothing), never
   * an error of the window's.
   */
  private async followServed(hub: string, agentId: string): Promise<boolean> {
    try {
      await this.client.follow(hub, agentId);
      return true;
    } catch (error) {
      if (error instanceof RequestError && error.code === "agent_gone") {
        this.client.log.info("follow_ended", { hub, agent: agentId });
        return false;
      } else {
        throw error;
      }
    }
  }

  /** Closes a tab: its agent keeps running on its hub; a draft's agent stops (nothing of it remains). */
  async closeTab(index: number): Promise<void> {
    const chosen = this.tabs()[index];
    // a tab whose agent is starting closes once it has started: a draft's agent then stops with it
    await (chosen !== undefined ? this.starts.get(`${chosen.hub}/${chosen.sessionId}`) : undefined);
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

  /**
   * A click on a separator of the chosen hub's sessions: its name's field opens in its line (one at a
   * time: another one's closes, as it was). No key opens it.
   */
  openSeparatorName(id: string): void {
    const hub = this.hub();
    if (hub === undefined) {
      return; // no hub, no separators
    } else if (this.naming?.hub === hub && this.naming.id === id) {
      // open already
    } else {
      this.naming = { hub, id };
      this.client.changed();
    }
  }

  /** The separator's field closes, its name as it was (Esc, a click elsewhere, a key of an action). */
  closeSeparatorName(): void {
    if (this.naming === undefined) {
      // nothing open
    } else {
      this.naming = undefined;
      this.client.changed();
    }
  }

  /**
   * Enter in the separator's field: its name is `text` (whitespace one space, trimmed); empty, the
   * name is cleared, and the separator may go where an unnamed one would. The field closes; the same
   * name sends nothing.
   */
  nameSeparator(id: string, text: string): void {
    const naming = this.naming;
    const name = separatorName(text);
    const separator = naming !== undefined ? this.client.workspaces.get(naming.hub)?.entries.find((entry) => entry.kind === "separator" && entry.id === id) : undefined;
    this.closeSeparatorName();
    if (naming === undefined || naming.id !== id || separator === undefined || separator.kind !== "separator") {
      return; // no field of this separator open, or the separator gone meanwhile
    } else if ((separator.name ?? "") === name) {
      // named so already: nothing to send
    } else {
      this.client.log.info("separator_named", { hub: naming.hub, separator: id, named: name !== "" });
      this.client.changeTabs(naming.hub, name !== "" ? { kind: "name", id, name } : { kind: "name", id });
      this.client.changed();
    }
  }

  /**
   * Moves a session one place up or down among its hub's (Ctrl+Shift+↑/↓), a separator counting as a
   * place: down from the last of a block, first in the next one; up from the first of a block, last
   * in the one above; down from the very last, a block of its own (alone in the last block already:
   * nothing); up from the very first, nothing. Never round.
   */
  async moveTabBy(tab: Tab, delta: -1 | 1): Promise<void> {
    const rows = placedOf(this.client, tab.hub, this.drafts);
    const at = rows.findIndex((row) => row.kind === "tab" && sameTab(row.record, tab));
    const above = rows[at - 1];
    if (at === -1) {
      return; // not among its hub's
    } else if (delta === 1 && at === rows.length - 1) {
      if (above === undefined || above.kind === "separator") {
        // alone in the last block: no block below to make
      } else {
        const made = separatorId();
        this.placeTab(tab, [...rows.slice(0, at), { kind: "separator", id: made }, ...rows.slice(at)], made);
      }
    } else if (delta === -1 && at === 0) {
      // the very first: nothing above
    } else {
      this.placeTab(tab, movedRow(rows, at, at + delta));
    }
  }

  /**
   * A tab dropped in the strip (the web's and the app's drag): onto a session, in its place; onto a
   * separator, first in the block below it; onto `+ new`, last in the first block; below the list, a
   * new block at the end.
   */
  async dropTab(key: TabKey, target: DropTarget): Promise<void> {
    const tab = this.tabs().find((candidate) => sameTab(candidate, key));
    const dropped = tab !== undefined ? droppedRows(placedOf(this.client, tab.hub, this.drafts), key, target, separatorId()) : undefined;
    if (tab === undefined) {
      return; // no such tab (closed meanwhile)
    } else if (dropped === undefined) {
      return; // nowhere new: onto itself, a session of another hub, a separator gone meanwhile
    } else {
      this.placeTab(tab, dropped.rows, dropped.made);
    }
  }

  /**
   * A tab put where `rows` (its hub's, rearranged) have it: after the entry of its hub's list nearest
   * above it (a window's own session joins the list there), the separator made for it (`made`)
   * before it. Where a new session is (the end of the first block), with nothing else telling it
   * from one, it is the window's own (again), in its order among them.
   */
  private placeTab(tab: Tab, rows: readonly Placed[], made?: string): void {
    const workspace = this.client.workspaces.get(tab.hub);
    const at = rows.findIndex((row) => row.kind === "tab" && sameTab(row.record, tab));
    if (workspace === undefined || at === -1) {
      this.notify("warning", `the sessions of ${tab.hub} do not move: its workspace is not here yet`);
    } else {
      const above = rows
        .slice(0, at)
        .reverse()
        .find((row) => (row.kind === "separator" ? row.id !== made : !row.own));
      const after = above === undefined ? null : above.kind === "separator" ? above.id : above.record.sessionId;
      const placed: TabChange = tab.draft
        ? { kind: "open", tab: tabRef({ ...tab, sessionFile: tab.agent?.sessionFile ?? tab.sessionFile }), after }
        : { kind: "move", sessionId: tab.sessionId, after };
      const changes: TabChange[] = made !== undefined ? [placed, { kind: "separate", id: made, before: tab.sessionId }] : [placed];
      const own = rows.flatMap((row) => (row.kind === "tab" && (row.own || sameTab(row.record, tab)) ? [row.record] : []));
      if (atNewPlace(tab.sessionId, applyTabChanges(workspace.entries, changes)) && this.isNew(tab)) {
        // a new session's place, and nothing else tells it from one: the window's own
        this.drafts = [...this.drafts.filter((draft) => !own.some((record) => sameTab(record, draft))), ...own];
        if (tab.draft) {
          // its own already: only its order among them
        } else {
          this.client.changeTabs(tab.hub, { kind: "close", sessionId: tab.sessionId });
        }
        this.client.changed();
      } else {
        // the hub's list has it there: joined, if it was the window's own
        this.client.changeTabs(tab.hub, ...changes);
        this.drafts = this.drafts.filter((draft) => !sameTab(draft, tab));
        this.client.changed();
      }
    }
  }

  /**
   * Whether a session is as a new one but for its place: no message, no name, no draft. A session of
   * the hub's whose transcript this window has not loaded is never taken for one.
   */
  private isNew(tab: Tab): boolean {
    const loaded = tab.agent !== undefined && this.client.full.has(agentKey(tab.hub, tab.agent.id));
    return (tab.draft || loaded) && !this.marked(tab) && this.draftText(tab) === "";
  }
}

/**
 * A hub's rows with the tab `key` dropped onto `target`, and the separator made for it (`made`, used
 * only below the list); undefined when it goes nowhere: no such tab, onto itself, onto a session of
 * another hub, onto a separator gone meanwhile. An emptied block's separator stays here: the
 * workspace's normalisation takes it away.
 */
export function droppedRows(rows: readonly Placed[], key: TabKey, target: DropTarget, made: string): { rows: Placed[]; made?: string } | undefined {
  const at = rows.findIndex((row) => row.kind === "tab" && sameTab(row.record, key));
  const dropped = rows[at];
  const rest = rows.filter((_row, index) => index !== at);
  if (dropped === undefined) {
    return undefined; // no such tab
  } else {
    switch (target.kind) {
      case "tab": {
        const to = rows.findIndex((row) => row.kind === "tab" && sameTab(row.record, target.tab));
        return to === -1 || to === at ? undefined : { rows: movedRow(rows, at, to) };
      }
      case "separator": {
        const below = rest.findIndex((row) => row.kind === "separator" && row.id === target.id);
        return below === -1 ? undefined : { rows: [...rest.slice(0, below + 1), dropped, ...rest.slice(below + 1)] };
      }
      case "new": {
        // where a new session goes: before the first separator, or last when there is none
        const first = rest.findIndex((row) => row.kind === "separator");
        const end = first === -1 ? rest.length : first;
        return { rows: [...rest.slice(0, end), dropped, ...rest.slice(end)] };
      }
      case "end":
        return { rows: [...rest, { kind: "separator", id: made }, dropped], made };
      default:
        throw new Error(`unknown drop target: ${JSON.stringify(target satisfies never)}`);
    }
  }
}

/** The rows with the one at `from` moved to `to` (the others keep their order). */
function movedRow(rows: readonly Placed[], from: number, to: number): Placed[] {
  const row = rows[from];
  const rest = rows.filter((_row, index) => index !== from);
  return row === undefined ? [...rows] : [...rest.slice(0, to), row, ...rest.slice(to)];
}
