// The harness TUI: the full-screen workbench over a ClientModel. Three columns — the tabs of open
// sessions, the active session's main area (its zones: main, above the editor, the editor or what
// takes its place, status, footer), the session's items — all drawn from `Workbench.screen()`;
// keys map to the shared keymap's actions, which the Workbench performs. The TUI keeps no screen
// state of its own beyond its widgets (the editor's text, scroll positions).

import { getMarkdownTheme, type SettingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  Container,
  Editor,
  Input,
  isKeyRelease,
  isKittyProtocolActive,
  ProcessTerminal,
  setKeybindings,
  Text,
  TuiAltScreen,
  VStack,
  type Component,
  type OverlayHandle,
  type Terminal,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import type { ComponentMouse } from "#protocol/hap.ts";
import type { ClientModel } from "#client/model/client-model.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import { CHAT_ACTIONS, globalKeys, type ActionId, type GlobalActionId } from "#client/input/actions.ts";
import { EDITING_KEYS } from "#client/input/editing.ts";
import { modeOf, type Mode } from "#client/input/modes.ts";
import { readKey } from "./key-read.ts";
import { DEFAULT_KEYMAP, type Keymap } from "#client/input/policy.ts";
import { LEFT_STRIP_MIN, subagentHeading, type EditorZone, type OverlayKind, type Screen, type StatusLine, type Tab, type TabKey, type Workbench } from "#client/workbench/workbench.ts";
import type { ScrollAnchor, TabView } from "#client/workbench/view-state.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { modeOfText } from "#protocol/modes.ts";
import { IdleWatch, IDLE_MARKS_ENV } from "./idle.ts";
import { layoutOf } from "#protocol/layout.ts";
import { modeColor } from "#extension/presentation/modes.ts";
import { GateDialog, selectListTheme } from "#extension/presentation/tui/gate.ts";
import { SecretDialog } from "#extension/presentation/tui/secret.ts";
import { choiceDialog, piDialog } from "#extension/presentation/tui/dialogs.ts";
import { ActionLines, Lines, SideStrip, VRule, Workspace, type StripRow } from "./columns.ts";
import { NewSessionView } from "./new-session.ts";
import { Footer } from "./footer.ts";
import type { Renderers } from "./presentation.ts";
import { HarnessPanel, PANEL_MIN_WIDTH, PANEL_WIDTH } from "./panel.ts";
import { hintLine, PickerView } from "./picker.ts";
import { LoginView } from "./login.ts";
import { HubDialogView } from "./hub-dialog.ts";
import { KeysDialogView } from "./keys-dialog.ts";
import { BrowsersDialogView } from "./browsers-dialog.ts";
import { MainScroll, MainSlot } from "./main-area.ts";
import { TaskHeadingView } from "./task-heading.ts";
import { TerminalView } from "./terminal-view.ts";
import { LoginCallback } from "./login-callback.ts";
import { HubAutocompleteProvider } from "./hub-complete.ts";
import { ChatEditor } from "./chat-editor.ts";
import { DialogFrame } from "#extension/presentation/tui/dialog-frame.ts";
import { SearchDialog, searchCount } from "./search-dialog.ts";
import { SPINNER_MS, spinnerFrame } from "#client/spinner.ts";
import { cut } from "#extension/presentation/tui/cut.ts";
import { librarySettings } from "./ui-settings.ts";
import { setLineFieldScrollOff } from "#extension/presentation/tui/line-field.ts";
import { interactionTitle } from "#client/workbench/dialogs.ts";
import { AskUserView } from "./ask-user.ts";
import { TranscriptView, type TranscriptOptions } from "./transcript.ts";
import { clipboardInsert, spaced, type Clipboard, type PasteTarget } from "./clipboard.ts";
import { copyToClipboard, getTheme, mermaidTransformer, openBrowser, piKeybindings, systemClipboard, themeController, type ThemeController } from "./pi-internals.ts";

// the strips: narrow, the transcript has the width
const LEFT_WIDTH = 18;
/** A tab's scroll comes back within this many frames of its transcript being drawn. */
const SCROLL_TRIES = 20;
/** Drawing ahead in the background: slices this long, this far apart (keys and frames come between). */
const AHEAD_SLICE_MS = 8;
const AHEAD_PAUSE_MS = 16;

export type AppOptions = {
  client: ClientModel;
  workbench: Workbench;
  renderers: Renderers;
  /** Where new sessions start. */
  cwd: string;
  onQuit(): void;
  /** The terminal (a virtual one in tests); the process's by default. */
  terminal?: Terminal;
  /** The system clipboard (a fake one in tests); pi's reading of it by default. */
  clipboard?: Clipboard;
  /** Opens a link in the operator's browser (tests record it); pi's opener by default. */
  openUrl?: (url: string) => void;
  /** Copies text to the system clipboard (tests record it); pi's copying by default. */
  copyText?: (text: string) => Promise<void>;
};

/**
 * pi-tui's keybindings from harness's tables alone (client/input): editing without letter chords
 * (editing.ts), the chat's keys and the client's global ones (its keymap), so the library's
 * components act and hint with harness's keys; the library's defaults harness gives other work
 * (Ctrl+T, Ctrl+Z suspending, Ctrl+V pasting an image, Ctrl+G's editor) are unbound.
 */
export function installKeybindings(keymap: Keymap = DEFAULT_KEYMAP): void {
  const global = (action: GlobalActionId): string[] => keymap.liveKeys(action).flatMap(globalKeys);
  setKeybindings(
    piKeybindings({
      ...EDITING_KEYS,
      "tui.input.submit": [...CHAT_ACTIONS["editor.submit"].keys],
      "tui.input.newLine": [...CHAT_ACTIONS["editor.newline"].keys],
      "app.interrupt": [...CHAT_ACTIONS["run.abort"].keys],
      "app.thinking.cycle": [...CHAT_ACTIONS["thinking.cycle"].keys],
      "app.exit": global("app.quit"),
      "app.model.select": global("model.select"),
      "app.model.cycleForward": [],
      "app.tools.expand": global("tools.expand"),
      "app.clear": [],
      "app.suspend": [],
      "app.clipboard.pasteImage": [],
      "app.thinking.toggle": [],
      "app.message.dequeue": [],
      "app.message.followUp": [],
      "app.editor.external": [],
      // PgUp/PgDn are the policy's (the chat's transcript.pageUp/pageDown)
      "tui.altScreen.pageUp": [],
      "tui.altScreen.pageDown": [],
      // the library's own prompt jumps and search over the screen: harness's keys (Ctrl/Alt+arrows,
      // Ctrl/Alt+F) do that work, and the library's would take them first
      "tui.altScreen.previousPrompt": [],
      "tui.altScreen.nextPrompt": [],
      "tui.altScreen.search": [],
      "tui.altScreen.searchNext": [],
      "tui.altScreen.searchPrevious": [],
      "tui.altScreen.searchClose": [],
      "tui.altScreen.top": [],
      "tui.altScreen.bottom": [],
    } as never),
  );
}

/**
 * A key's name in a mode, as the policy reads it (key-read.ts): its character's, its place's, the
 * place guessed for it — the first the keymap has a key for (Keymap.resolve).
 */
export function keyNameOf(data: string, keymap: Keymap = DEFAULT_KEYMAP, mode: Mode = CHAT_MODE): string | undefined {
  return keymap.resolve(readKey(data, keymap), mode);
}

const CHAT_MODE: Mode = { kind: "chat", completing: false };

/** Lines of the page before kept in sight when PgUp/PgDn turn it (pi-tui's own overlap). */
const PAGE_OVERLAP = 4;

function statusColor(theme: Theme, line: StatusLine): string {
  switch (line.level) {
    case "error":
      return theme.fg("error", ` ${line.text}`);
    case "warning":
      return theme.fg("warning", ` ${line.text}`);
    case "info":
      return theme.fg("dim", ` ${line.text}`);
    default:
      throw new Error(`unknown status level: ${String(line.level satisfies never)}`);
  }
}


/** A component of an extension drawn in the agent: its latest lines, keys and width go back to it. */
class BridgedView implements Component {
  focused = false;
  private width = 0;
  private rows = 0;
  private readonly lines: () => readonly string[];
  private readonly input: (data: string) => void;
  private readonly resize: (width: number, rows: number) => void;
  private readonly pointer: (event: ComponentMouse) => void;
  private readonly height: () => number;

  constructor(lines: () => readonly string[], input: (data: string) => void, resize: (width: number, rows: number) => void, pointer: (event: ComponentMouse) => void, height: () => number) {
    this.lines = lines;
    this.input = input;
    this.resize = resize;
    this.pointer = pointer;
    this.height = height;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const rows = this.height();
    if (width !== this.width || rows !== this.rows) {
      this.width = width;
      this.rows = rows;
      this.resize(width, rows);
    } else {
      // drawn at this size already
    }
    return this.lines().map((line) => cut(line, width));
  }

  handleInput(data: string): void {
    this.input(data);
  }

  /** The pointer goes to the component in the agent, at the cell it is over. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "drag") {
      return undefined; // the component has no drags across the bridge
    } else {
      this.pointer({ type: event.type, button: event.button, x: event.x, y: event.y, ...(event.wheelDelta !== undefined ? { wheelDelta: event.wheelDelta } : {}) });
      return { handled: true };
    }
  }
}

export class App {
  private readonly client: ClientModel;
  private readonly clipboard: Clipboard;
  private readonly workbench: Workbench;
  private readonly tui: TuiAltScreen;
  private readonly renderers: Renderers;
  /** The interface settings as the library's components read them (ui-settings.ts), made again when they change. */
  private settings: SettingsManager;
  private settingsOf: Record<string, unknown> | undefined;
  /** The keymap pi-tui's keybindings were installed from: again when the client's keys change. */
  private installedKeys: Keymap;
  private readonly theme: ThemeController;
  private readonly cwd: string;
  private readonly onQuit: () => void;
  private readonly strip: SideStrip;
  private newSessionView: NewSessionView | undefined;
  private readonly transcript: TranscriptView;
  private readonly transcriptScroll: MainScroll;
  private loadingOlder = false;
  private prefillApplied: string | undefined;
  private urlOpened: string | undefined;
  private readonly openUrl: (url: string) => void;
  private readonly loginCallback: LoginCallback;
  private aheadTimer: NodeJS.Timeout | undefined;
  private readonly copyText: (text: string) => Promise<void>;
  private themeApplied: string | undefined;
  private readonly taskOutput = new Lines();
  /** What stays above the main area's scroll: a subagent's line over its transcript, a task's heading over its output. */
  private readonly mainHeading = new MainSlot();
  private readonly subagentHeading = new Lines();
  private readonly taskHeading = new TaskHeadingView(getTheme);
  private readonly mainArea = new MainSlot();
  private readonly aboveEditor = new Container();
  /** The blank line after the transcript, the queue, the run going on. */
  private readonly aboveLines = new ActionLines((line) => getTheme().bg("userMessageBg", line));
  /** The window's own lines, the extensions' widgets next to the field. */
  private readonly nearEditor = new Lines();
  private readonly editorZone = new Container();
  private readonly footer: Footer;
  /** The extensions' statuses, last under the footer. */
  private readonly extensionStatus = new Lines();
  /** The active tab's editor: each tab has its own (its cursor, undo, history, pasted blocks). */
  private editor: Editor;
  private readonly editors = new Map<string, Editor>();
  /** The tab shown now (`node/sessionId`), whose editor and scroll are in use. */
  private shownTab: TabKey | undefined;
  /** The scroll of a tab that came back, applied once its transcript is drawn. */
  private pendingScroll: ScrollAnchor | undefined;
  /** Scrolls to a place tried again after the next frame (scrollToLine). */
  private scrollTries = 0;
  /** What the editor zone shows now: the editor, an interaction or a picker (by id). */
  private editorShown = "editor";
  private editorComponent: Component | undefined;
  private readonly overlayHandles = new Map<OverlayKind, OverlayHandle>();
  /** Turns the run's spinner while a run goes on: each frame draws the line above the field again (and the tools' timers). */
  private spinner: NodeJS.Timeout | undefined;

  private turnSpinner(running: boolean): void {
    if (running && this.spinner === undefined) {
      this.spinner = setInterval(() => {
        if (this.screen !== undefined) {
          this.drawAboveEditor(this.screen);
          this.tui.requestRender();
        } else {
          // not drawn yet
        }
      }, SPINNER_MS);
      this.spinner.unref();
    } else if (!running && this.spinner !== undefined) {
      clearInterval(this.spinner);
      this.spinner = undefined;
    } else {
      // turning, or still
    }
  }

  /** The search's current match centered last (its `center`), and the workbench's last view put back (Screen.restore). */
  private centered: number | undefined;
  private restoreSeen = 0;
  private componentOverlay: { id: string; handle: OverlayHandle } | undefined;
  private screen: Screen | undefined;
  private programStatus = "";

  constructor(options: AppOptions) {
    this.installedKeys = options.workbench.keymap();
    installKeybindings(this.installedKeys);
    this.settings = librarySettings(options.client.ui.values);
    this.settingsOf = options.client.ui.values;
    this.client = options.client;
    this.clipboard = options.clipboard ?? systemClipboard;
    this.openUrl = options.openUrl ?? openBrowser;
    this.copyText = options.copyText ?? copyToClipboard;
    this.workbench = options.workbench;
    // actions chosen in the panel act as their keys do
    this.workbench.uiAct = (action) => this.act(action);
    // a login on another machine's hub: the browser's way back comes through this machine
    this.loginCallback = new LoginCallback(
      (node) => node === undefined || node === this.client.home,
      (interactionId, answer) => this.workbench.answer(interactionId, answer),
      (message) => this.workbench.notify("warning", message),
    );
    this.renderers = options.renderers;
    this.cwd = options.cwd;
    this.onQuit = options.onQuit;
    const terminal = options.terminal ?? new ProcessTerminal();
    this.tui = new TuiAltScreen(terminal, true, undefined, { mouse: true });
    // when the window is idle: for tests, never for time (idle.ts)
    this.idle = new IdleWatch(this.tui, terminal, this.workbench, process.env[IDLE_MARKS_ENV] === "1" && options.terminal === undefined ? { input: process.stdin } : undefined);
    // a tab's scroll being put back (its entry drawn, older ones loading) is the window's own waiting
    // (a scroll waits for its transcript's agent: until it comes, that is what the window waits on)
    this.idle.waitingOn = () => {
      const restoring = this.pendingScroll !== undefined && this.screen?.agent !== undefined && this.screen.tab?.agent !== undefined && this.screen.zones.main.kind === "transcript";
      return [...(restoring || this.scrollTries > 0 ? ["scroll"] : []), ...(this.loadingOlder ? ["older entries"] : [])];
    };
    // the theme as pi applies it (before any component draws): the user's UI theme or pi's setting,
    // the system theme from the terminal's colors (asked at start), light/dark switches followed
    this.themeApplied = this.uiTheme();
    this.theme = themeController(this.tui, {
      settings: () => this.settings,
      theme: this.themeApplied,
      onError: (message) => this.workbench.notify("error", `theme: ${message}`),
      // as in pi: components draw in the theme of the moment, so a redraw is enough
      onChanged: () => {
        this.tui.invalidate();
        this.tui.requestRender();
      },
    });
    const theme = (): Theme => getTheme();
    const failed = (error: unknown): void => this.workbench.notify("error", error instanceof Error ? error.message : String(error));
    this.strip = new SideStrip(theme, () => this.tui.terminal.rows, {
      open: (row) => void this.openStripRow(row).catch(failed),
      close: (tab) => void this.workbench.closeTab(tab.index).catch(failed),
      move: (tab, delta) => void this.workbench.moveTabBy(tab, delta).catch(failed),
      leave: () => this.leaveStrip(),
    });
    this.transcript = new TranscriptView(this.tui, theme, this.renderers, this.cwd, this.transcriptOptions());
    this.footer = new Footer(theme);
    this.editor = this.newEditor();
    this.mainArea.show(this.transcript);
    this.aboveEditor.addChild(this.aboveLines);
    this.aboveEditor.addChild(this.nearEditor);
    this.editorZone.addChild(this.editor);

    this.transcriptScroll = new MainScroll(this.mainArea, () => {
      // near the top, the older entries come next
      this.tui.requestRender();
      setImmediate(() => (this.screen !== undefined && this.screen.zones.main.kind === "transcript" ? this.loadOlderAtTop(this.screen) : undefined));
    });
    // the transcript draws what is in sight: the scroll view tells it where that is
    this.transcript.attach(
      () => ({ top: this.transcriptScroll.scrollTop, height: this.transcriptScroll.viewportHeight || this.tui.terminal.rows, followingEnd: this.transcriptScroll.isFollowingEnd }),
      (lines) => this.transcriptScroll.keepPlace(lines),
    );
    const main = new VStack([
      { component: this.mainHeading, basis: "auto", shrink: 1 },
      { component: this.transcriptScroll, basis: 0, grow: 1, minSize: 3 },
      { component: this.aboveEditor, basis: "auto" },
      { component: this.editorZone, basis: "auto", shrink: 1, minSize: 3 },
      { component: this.footer, basis: "auto" },
      { component: this.extensionStatus, basis: "auto" },
    ]);
    const left = (viewport: { width: number }): boolean => viewport.width >= LEFT_STRIP_MIN;
    this.tui.setLayoutRoot(
      new Workspace(
        [
          { component: this.strip, basis: LEFT_WIDTH, visible: left },
          { component: new VRule(theme, () => this.tui.terminal.rows, () => this.stripFocused), basis: 1, visible: left },
          { component: main, basis: 0, grow: 1 },
        ],
        // the pointer over anything else: no strip row lit
        () => this.strip.clearHover() || this.aboveLines.clearHover(),
      ),
    );
    this.tui.addInputListener((data) => this.onKey(data));
    this.client.onChange(() => this.refresh());
  }

  private readonly idle: IdleWatch;

  /** Resolves once the window waits on nothing of its own and its last frame is drawn (idle.ts). */
  whenIdle(): Promise<void> {
    return this.idle.whenIdle();
  }

  /** What the window waits on now (idle when nothing): a test tells it when its wait fails. */
  waitingNow(): string[] {
    return this.idle.waitingNow();
  }

  async start(): Promise<void> {
    this.tui.start();
    this.theme.applyFromSettings();
    this.tui.setFocus(this.editor);
    // the active tab: its agent followed, or started in the background (activate: `starting…` meanwhile)
    await this.workbench.activate(this.workbench.active);
    this.refresh();
  }

  stop(): void {
    this.turnSpinner(false);
    this.theme.dispose();
    this.setProgramStatus({ state: "clear" });
    this.tui.stop();
  }

  /** The mode the editor's border shows, from the text as it is now (each draw: typing `!` recolors it). */
  /** The mode the editor's border shows now (for tests and drivers). */
  borderMode(): ReturnType<typeof modeOfText>["mode"] {
    return this.editorMode();
  }

  private newEditor(): Editor {
    return new ChatEditor(
      this.tui,
      { borderColor: (text) => modeColor(this.editorMode(), getTheme().getColorMode(), text), selectList: selectListTheme(getTheme()) },
      { border: (text) => getTheme().fg("border", text), dim: (text) => getTheme().fg("dim", text), scrollOff: () => this.workbench.scrollOff().vertical, submit: () => void this.act("editor.submit") },
    );
  }

  /**
   * Another tab comes to the screen: the one leaving keeps its scroll, the coming one gets its own
   * editor (made with its draft the first time) and its scroll back.
   */
  private switchTab(tab: Tab | undefined, view: TabView | undefined): void {
    this.keepScroll();
    this.shownTab = tab !== undefined ? { hub: tab.hub, sessionId: tab.sessionId } : undefined;
    const key = tab !== undefined ? `${tab.hub}/${tab.sessionId}` : "";
    let editor = this.editors.get(key);
    if (editor === undefined) {
      editor = this.newEditor();
      editor.setText(tab !== undefined ? this.workbench.draftText(tab) : "");
      const made = editor;
      made.onChange = () => {
        // the tab as it is now (it may have joined the workspace meanwhile); the draft is the whole
        // message, a paste's marker taken back (the marker is this field's own way of showing it)
        const current = this.workbench.tabs().find((candidate) => tab !== undefined && candidate.hub === tab.hub && candidate.sessionId === tab.sessionId);
        if (current !== undefined) {
          this.workbench.setDraft(current, made.getExpandedText());
        } else {
          // the tab is closed
        }
      };
      this.editors.set(key, editor);
    } else {
      // the tab's own editor, as it was left
    }
    if (this.editorZone.children.includes(this.editor)) {
      this.editorZone.clear();
      this.editorZone.addChild(editor);
      this.tui.setFocus(editor);
    } else {
      // something else stands in the editor's place: the editor comes back with it
    }
    this.editor = editor;
    this.pendingScroll = view?.scroll ?? "follow";
    void this.loadCompletions().catch(() => undefined);
  }

  /** Where the shown tab's transcript is: following its end, or the entry at its top. */
  private keepScroll(): void {
    const shown = this.shownTab;
    if (shown === undefined || this.pendingScroll !== undefined || this.screen?.zones.main.kind !== "transcript") {
      return; // nothing shown, its scroll not applied yet, or not its transcript
    } else if (this.transcriptScroll.isFollowingEnd) {
      this.workbench.updateView(shown, { scroll: "follow" });
    } else {
      const at = this.transcript.itemAt(this.transcriptScroll.scrollTop);
      this.workbench.updateView(shown, { scroll: at ?? "follow" });
    }
  }

  /** A tab's scroll back: the end it followed, or its entry at the top (older entries load until it is drawn). */
  private restoreScroll(screen: Screen): void {
    const anchor = this.pendingScroll;
    const agent = screen.agent;
    const tab = screen.tab;
    if (anchor === undefined || agent === undefined || tab?.agent === undefined) {
      return; // nothing to restore, or nothing drawn yet
    } else if (anchor === "follow") {
      this.pendingScroll = undefined;
      this.transcriptScroll.scrollToEnd();
    } else if (this.transcript.width === 0) {
      // not drawn yet: its places are known after the first frame
      this.idle.afterFrame(() => this.refresh());
      this.tui.requestRender();
    } else {
      const line = this.transcript.lineOf(anchor.key);
      if (line !== undefined) {
        this.pendingScroll = undefined;
        this.scrollToLine(() => {
          const start = this.transcript.lineOf(anchor.key);
          return start !== undefined ? start + anchor.offset : undefined;
        }, 0);
      } else if (!agent.complete && !this.loadingOlder) {
        // not loaded yet: the session's other ranges come, the entry among them
        this.loadingOlder = true;
        void (this.client.sourceOf(agent)?.load() ?? Promise.resolve())
          .catch(() => (this.pendingScroll = "follow"))
          .finally(() => {
            this.loadingOlder = false;
            this.refresh();
          });
      } else if (agent.complete) {
        this.pendingScroll = undefined; // the entry is gone
      } else {
        // a load is on its way
      }
    }
  }

  /**
   * Scrolls the transcript to a place once the scroll view knows the transcript's height: it learns
   * it when it draws, so a line past the height it knew is tried again after the next frames. The
   * place is found again at each try: blocks above drawn meanwhile (their estimates replaced) move it.
   */
  private scrollToLine(target: () => number | undefined, tries: number): void {
    const line = target();
    if (line === undefined) {
      return; // the place is gone (another tab, its entries reloaded)
    } else {
      this.transcriptScroll.scrollTo(line, { disableFollow: true });
      this.tui.requestRender();
      if (this.transcriptScroll.scrollTop !== line && tries < SCROLL_TRIES) {
        // tried again once the frame asked for is drawn (the window waits on it meanwhile)
        this.scrollTries += 1;
        this.idle.afterFrame(() => {
          this.scrollTries -= 1;
          this.scrollToLine(target, tries + 1);
        });
      } else {
        // there, or the transcript is shorter than the line
      }
    }
  }

  /** Keeps the window's state now: the shown tab's scroll and every draft (on quitting). */
  async keepWindow(): Promise<void> {
    this.keepScroll();
    await Promise.all([this.workbench.saveViews(), this.workbench.flushDrafts()]);
  }

  /**
   * The drafts of the tabs not shown follow their hub (written on another device meanwhile); the
   * shown one is being typed in here and stays as it is.
   */
  private followDrafts(): void {
    const shown = this.shownTab !== undefined ? `${this.shownTab.hub}/${this.shownTab.sessionId}` : "";
    for (const tab of this.workbench.tabs()) {
      const key = `${tab.hub}/${tab.sessionId}`;
      const editor = this.editors.get(key);
      const edited = this.workbench.takeEditedDraft(tab);
      const text = edited ?? this.workbench.draftText(tab);
      if ((key !== shown || edited !== undefined) && editor !== undefined && editor.getExpandedText() !== text) {
        // another device's draft, or the prompt editor's text for this one
        editor.setText(text);
      } else {
        // shown and typed in here, not made yet, or as it is
      }
    }
  }

  private editorMode(): ReturnType<typeof modeOfText>["mode"] {
    return this.workbench.editorMode(this.editor.getText());
  }

  /** Redraws from the workbench's screen. */
  private refresh(): void {
    const theme = getTheme();
    const screen = this.workbench.screen(this.tui.terminal.columns, { mode: this.editorMode() });
    this.screen = screen;
    this.followTheme();
    if (screen.openUrl !== undefined && screen.openUrl.key !== this.urlOpened) {
      // a sign-in link of the active session: this machine's browser (the status line has the link too)
      this.urlOpened = screen.openUrl.key;
      this.openUrl(screen.openUrl.url);
    } else {
      // no new link
    }
    if (screen.prefill !== undefined && screen.prefill.key !== this.prefillApplied) {
      this.prefillApplied = screen.prefill.key;
      this.editor.setText(screen.prefill.text);
    } else {
      // the editor has it already
    }
    const tab = screen.tab;
    if (tab !== undefined && (tab.glyph === "✓" || tab.glyph === "✗")) {
      // the user is looking at it: what it finished is seen
      void this.workbench.markSeen(tab).catch(() => undefined);
    } else {
      // nothing unseen in the active tab
    }
    if ((tab === undefined) !== (this.shownTab === undefined) || (tab !== undefined && (tab.hub !== this.shownTab?.hub || tab.sessionId !== this.shownTab.sessionId))) {
      this.switchTab(tab, screen.view);
    } else {
      // the same tab
    }
    this.followDrafts();

    this.strip.content = {
      hubs: screen.hubs,
      hub: screen.hub,
      tabs: screen.tabs,
      active: screen.active,
      newSession: screen.newSession !== undefined,
      items: screen.items,
      selected: screen.selected,
      mode: screen.agent?.state.mode ?? tab?.mode ?? "plan",
    };
    this.footer.model = screen.zones.footer.agent;
    this.footer.hub = screen.zones.footer.hub;
    this.footer.account = screen.zones.footer.account;
    setLineFieldScrollOff(this.workbench.scrollOff().horizontal);

    this.drawMain(screen);
    this.drawAboveEditor(screen);
    this.drawEditorZone(screen.zones.editor);
    this.extensionStatus.lines = screen.zones.extensionStatus !== undefined ? [theme.fg("dim", ` ${screen.zones.extensionStatus}`)] : [];
    this.drawOverlays(screen);
    this.updateProgramStatus(screen);
    this.tui.requestRender();
    this.drawAhead();
  }

  /** The background's drawing: transcripts' blocks not drawn yet, a slice between frames until none is left. */
  private drawAhead(): void {
    if (this.aheadTimer === undefined) {
      this.aheadTimer = setTimeout(() => {
        this.aheadTimer = undefined;
        const before = this.transcript.blockDraws;
        const more = this.transcript.renderAhead(AHEAD_SLICE_MS);
        if (this.transcript.blockDraws !== before) {
          this.tui.requestRender(); // what was drawn shows (heights changed)
        } else {
          // nothing was left to draw
        }
        if (more) {
          this.drawAhead();
        } else {
          // all drawn until something changes
        }
      }, AHEAD_PAUSE_MS);
      this.aheadTimer.unref();
    } else {
      // a slice is due already
    }
  }

  private drawMain(screen: Screen): void {
    const main = screen.zones.main;
    this.mainHeading.show(this.subagentHeading);
    this.subagentHeading.lines = []; // a subagent's view sets its own, a task's view its heading
    switch (main.kind) {
      case "transcript": {
        this.swapMain(this.transcript);
        if (this.transcript.expanded !== screen.toolsExpanded) {
          this.transcript.expanded = screen.toolsExpanded;
          this.transcript.rebuild();
        } else {
          // the same expansion
        }
        this.transcript.open = screen.view?.open ?? [];
        this.transcript.search = screen.search;
        this.transcript.show(screen.agent);
        if (screen.restore !== this.restoreSeen) {
          // the search left with Esc: the view goes back where it was
          this.restoreSeen = screen.restore;
          this.pendingScroll = screen.view?.scroll ?? "follow";
        } else {
          // nothing put back
        }
        this.restoreScroll(screen);
        this.centerMatch(screen);
        if (screen.reveal !== undefined && screen.reveal.seq !== this.revealed) {
          // a document the help shows: from its first line
          const key = screen.reveal.key;
          this.revealed = screen.reveal.seq;
          this.transcript.show(screen.agent);
          this.scrollToLine(() => this.transcript.lineOf(key), 0);
        } else {
          // nothing to bring into sight
        }
        if (this.pendingScroll === undefined) {
          this.loadOlderAtTop(screen);
        } else {
          // the tab's own scroll comes first
        }
        break;
      }
      case "task": {
        // its heading stays, its output scrolls under it
        this.taskHeading.heading = main.heading;
        this.mainHeading.show(this.taskHeading);
        this.swapMain(this.taskOutput);
        this.taskOutput.lines = main.output.split("\n").map((line) => ` ${line}`);
        break;
      }
      case "subagent": {
        // its transcript (its agent's session), steered from the editor
        this.subagentHeading.lines = [getTheme().fg("dim", ` ${subagentHeading(main)} · ${this.workbench.keymap().hint("items.prev")} back`)];
        if (main.agent !== undefined) {
          this.swapMain(this.transcript);
          this.transcript.show(main.agent);
        } else {
          // its agent is gone: the heading alone
          this.swapMain(this.taskOutput);
          this.taskOutput.lines = [];
        }
        break;
      }
      case "newSession": {
        if (this.newSessionView?.choice !== main.choice) {
          this.newSessionView = new NewSessionView(main.choice, getTheme, () => this.tui.terminal.rows - 4, (error) =>
            this.workbench.notify("error", error instanceof Error ? error.message : String(error)),
          );
        } else {
          // the same choice: it redraws from its model
        }
        this.swapMain(this.newSessionView);
        break;
      }
      default:
        throw new Error(`unknown main zone: ${JSON.stringify(main satisfies never)}`);
    }
  }

  private swapMain(component: Component): void {
    this.mainArea.show(component);
  }

  /**
   * Scrolled to the top of what is loaded: the older entries come next, and the view stays on the
   * line it showed (the first item it had, now further down).
   */
  /** The load of older entries under way, if any (drivers wait for it). */
  olderLoad: Promise<void> | undefined;

  /** Transcript blocks drawn so far (tests check that a frame's work does not grow with the session). */
  get blockDraws(): number {
    return this.transcript.blockDraws;
  }

  /** Whether the background drew every transcript block it has (nothing is due). */
  get drawnAhead(): boolean {
    return this.aheadTimer === undefined;
  }

  /** Whether the whole transcript fits on the screen (then its top is on the screen too). */
  private transcriptFits(): boolean {
    const height = this.transcriptScroll.viewportHeight;
    return height > 0 && this.transcript.height <= height;
  }

  /** Ctrl+Home: the transcript's first line, its older entries loaded first. */
  private async transcriptTop(): Promise<void> {
    const screen = this.screen;
    const tab = screen?.tab;
    const agent = screen?.agent;
    if (tab?.agent !== undefined && agent !== undefined && !agent.complete) {
      try {
        // the session's start is read first, then the rest
        await this.client.sourceOf(agent)?.focus("start");
        this.transcript.show(agent);
      } catch (error) {
        this.workbench.notify("error", `older entries: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      // all of it is here
    }
    this.transcriptScroll.scrollTo(0, { disableFollow: true });
    this.tui.requestRender();
  }

  /** The last Screen.reveal scrolled to. */
  private revealed: number | undefined;

  private loadOlderAtTop(screen: Screen): void {
    const agent = screen.agent;
    const tab = screen.tab;
    // the session's first item (this window's own, the intro, may come before it)
    const first = agent?.items.find((item) => item.kind !== "local" && item.kind !== "document");
    const source = agent !== undefined ? this.client.sourceOf(agent) : undefined;
    if (this.loadingOlder || agent === undefined || tab?.agent === undefined || source === undefined || first?.kind !== "gap") {
      return; // loading, nothing older, or nothing shown
    } else if (this.transcriptScroll.scrollTop >= 2 * this.transcriptScroll.viewportHeight || (this.transcriptScroll.isFollowingEnd && !this.transcriptFits())) {
      return; // two screens or more from the top (a transcript shorter than the screen is at its top while it follows the end)
    } else {
      // the entries just above come first; what arrives above keeps the view where it is (TranscriptView)
      this.loadingOlder = true;
      this.olderLoad = source
        .focus(first.to - 1)
        .then(() => this.tui.requestRender())
        .catch((error: unknown) => this.workbench.notify("error", `older entries: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => {
          this.loadingOlder = false;
          this.olderLoad = undefined;
        });
    }
  }

  /**
   * The current match's line in the middle of the transcript's area, once per change of the current
   * match: its block opened, its first line with the query; at the session's ends the view stops at
   * the edge (no blank lines are added).
   */
  private centerMatch(screen: Screen): void {
    const search = screen.search;
    if (search === undefined) {
      this.centered = undefined;
    } else if (search.current === undefined || search.center === this.centered) {
      // nothing to show, or shown
    } else {
      const current = search.current;
      const top = (): number | undefined => {
        const line = this.transcript.matchLine(current);
        const height = this.transcriptScroll.viewportHeight || this.tui.terminal.rows;
        return line !== undefined ? Math.max(0, Math.min(line - Math.floor(height / 2), this.transcript.height - height)) : undefined;
      };
      if (top() !== undefined) {
        this.centered = search.center;
        this.scrollToLine(top, 0);
      } else {
        // its block is not loaded or drawn yet: the next screen tries again
      }
    }
  }

  private drawAboveEditor(screen: Screen): void {
    const theme = getTheme();
    const above = screen.zones.aboveEditor;
    const mode = screen.agent?.state.mode ?? "plan";
    // a blank line between the transcript and what follows it; the queue and its hint, one control (a
    // click takes the messages back into the field); the run going on
    const blank = screen.zones.main.kind === "transcript" ? [""] : [];
    const queue = above.queue.length > 0 ? [...above.queue.map((entry) => theme.fg("dim", ` ⤷ ${entry.kind === "steer" ? "steer" : "next"}: ${entry.text}`)), theme.fg("dim", `   ${above.queueHint}`)] : [];
    const running = above.running !== undefined ? [modeColor(mode, theme.getColorMode(), ` ${spinnerFrame(Date.now())} ${above.running}`)] : [];
    // what changed of what the session loaded: it stays until a reload (a click reloads)
    const changed = above.changed !== undefined ? [theme.fg("warning", ` ${above.changed}`)] : [];
    const edit = (): void => void this.act("queue.edit");
    const reload = (): void => void this.act("resources.reload");
    this.aboveLines.lines = [...blank, ...queue, ...running, ...changed];
    this.aboveLines.actions = [...blank.map(() => undefined), ...queue.map(() => edit), ...running.map(() => undefined), ...changed.map(() => reload)];
    this.turnSpinner(above.running !== undefined);
    this.nearEditor.lines = [...above.status.map((line) => statusColor(theme, line)), ...above.widgets];
  }

  /** The editor, or the interaction or picker in its place. */
  private drawEditorZone(zone: EditorZone): void {
    const id =
      zone.kind === "editor"
        ? "editor"
        : zone.kind === "interaction"
          ? `interaction:${zone.request.id}`
          : zone.kind === "component"
            ? `component:${zone.component.componentId}`
            : zone.kind === "hint"
              ? "hint"
              : zone.kind === "hub"
                ? `hub:${zone.dialog.hub}`
                : zone.kind === "keys"
                ? "keys"
                : zone.kind === "browsers"
                ? `browsers:${zone.dialog.hub}`
                : zone.kind === "search"
                  ? "search"
                  : `picker:${zone.picker.id}:${zone.picker.scope ?? 0}`;
    if (id === this.editorShown) {
      return;
    } else {
      this.editorShown = id;
      // what the zone showed ends: a running ask_user prompt stops; a login's callback stops listening
      (this.editorComponent as { dispose?: () => void } | undefined)?.dispose?.();
      if (zone.kind !== "interaction" || zone.request.kind !== "login") {
        this.loginCallback.stop();
      } else {
        // the login's next step follows it (interactionView)
      }
      this.editorZone.clear();
      switch (zone.kind) {
        case "editor":
          this.editorComponent = undefined;
          this.editorZone.addChild(this.editor);
          this.tui.setFocus(this.editor);
          break;
        case "interaction": {
          const title = interactionTitle(zone.request, zone.from);
          this.showDialog(this.interactionView(zone.request), () => title);
          break;
        }
        case "component":
          this.showDialog(this.bridgedView(zone.component.componentId), () => "extension");
          break;
        case "picker": {
          const title = zone.picker.title;
          this.showDialog(
            new PickerView(zone.picker, getTheme, {
              scope: () => this.workbench.nextPickerScope(),
              cancel: () => this.workbench.closePicker(),
              thinking: (value, delta) => this.workbench.pickerThinking(value, delta),
              favorite: (value) => void this.workbench.pickerFavorite(value),
              makeDefault: (value) => void this.workbench.pickerDefault(value),
            }),
            () => title,
          );
          break;
        }
        case "hub": {
          const dialog = zone.dialog;
          this.showDialog(new HubDialogView(this.tui, getTheme, dialog), () => dialog.title());
          break;
        }
        case "keys":
          this.showDialog(new KeysDialogView(getTheme, zone.dialog, () => this.workbench.keymap(), () => this.tui.requestRender()), () => "keys");
          break;
        case "browsers":
          this.showDialog(new BrowsersDialogView(getTheme, zone.dialog, () => this.workbench.keymap(), () => this.tui.requestRender()), () => `browsers of ${zone.dialog.hub}`);
          break;
        case "search": {
          const actions = { query: (text: string) => this.workbench.setSearch(text), step: (direction: 1 | -1) => this.workbench.stepSearch(direction), end: (how: "stay" | "back") => this.workbench.endSearch(how) };
          const count = (): string => (this.screen?.zones.editor.kind === "search" ? searchCount(getTheme(), this.screen.zones.editor.search) : "");
          this.showDialog(new SearchDialog(getTheme, zone.search, actions), () => "search", count);
          break;
        }
        case "hint": {
          // the main zone takes the keyboard (choosing a new session's folder); its keys show here
          const hint = new Text(hintLine(getTheme(), zone.hints), 0, 0);
          this.editorComponent = this.newSessionView;
          this.editorZone.addChild(hint);
          if (this.newSessionView !== undefined) {
            this.tui.setFocus(this.newSessionView);
          } else {
            // drawn with the main zone, which comes first
          }
          break;
        }
        default:
          throw new Error(`unknown editor zone: ${JSON.stringify(zone satisfies never)}`);
      }
    }
  }

  /** A dialog in the editor's place, in the one frame of dialogs; it takes the keys. */
  private showDialog(dialog: Component, title: () => string, right: () => string = () => ""): void {
    this.editorComponent = dialog;
    this.editorZone.addChild(new DialogFrame(getTheme, title, dialog, right));
    this.tui.setFocus(dialog);
  }

  private interactionView(request: InteractionRequest): Component {
    const theme = getTheme();
    const answer = (value: unknown): void => void this.workbench.answer(request.id, value);
    switch (request.kind) {
      case "gate":
        return new GateDialog(this.tui, theme, request.payload, answer);
      case "secret":
        return new SecretDialog(this.tui, theme, request.payload, answer);
      case "questions":
        return new AskUserView(this.tui, getTheme, request.payload, answer, (message) => this.workbench.notify("info", message));
      case "choice":
        return choiceDialog(this.tui, request.payload, answer);
      case "pi-dialog":
        return piDialog(this.tui, request.payload, answer);
      case "login":
        this.loginCallback.follow(request, this.workbench.activeTab()?.hub);
        return new LoginView(this.tui, getTheme, request.payload, answer, {
          open: (url) => this.openUrl(url),
          copy: (text) => this.copyText(text),
          notify: (message) => this.workbench.notify("info", message),
        });
      case "display":
        return new Text(theme.fg("dim", ` display ${request.payload.path}`), 0, 0);
      default:
        throw new Error(`unknown interaction: ${JSON.stringify(request satisfies never)}`);
    }
  }

  private bridgedView(componentId: string): BridgedView {
    return new BridgedView(
      () => this.screen?.agent?.components.find((component) => component.componentId === componentId)?.lines ?? [],
      (data) => void this.workbench.componentInput(componentId, data),
      (width, rows) => void this.workbench.componentResize(componentId, width, rows),
      (event) => void this.workbench.componentMouse(componentId, event),
      () => this.tui.terminal.rows,
    );
  }

  /** Overlays: the harness panel and the hidden strips, over the right or left edge. */
  /** The session's terminal over the main area, and the geometry it was shown at. */
  private terminalOverlay: { view: TerminalView; handle: OverlayHandle; geometry: string } | undefined;

  /**
   * The terminal's frame: 86% of the main area's width, centered on it; 2 rows from the top; its
   * bottom above the footer's lines.
   */
  private terminalGeometry(): { col: number; row: number; width: number; height: number } {
    const columns = this.tui.terminal.columns;
    const left = columns >= LEFT_STRIP_MIN ? LEFT_WIDTH + 1 : 0;
    const main = columns - left;
    const width = Math.max(10, Math.floor(main * 0.86));
    const below = this.footer.render(columns).length + this.extensionStatus.render(columns).length;
    return { col: left + Math.floor((main - width) / 2), row: 2, width, height: Math.max(4, this.tui.terminal.rows - 2 - below) };
  }

  private drawTerminal(screen: Screen): void {
    const model = screen.terminal;
    const geometry = this.terminalGeometry();
    const key = JSON.stringify(geometry);
    const shown = this.terminalOverlay;
    if (shown !== undefined && (model !== shown.view.terminal || key !== shown.geometry)) {
      shown.handle.hide();
      this.terminalOverlay = undefined;
    } else {
      // shown as it should be, or nothing shown
    }
    if (model !== undefined && this.terminalOverlay === undefined) {
      const failed = (error: unknown): void => this.workbench.notify("error", `terminal: ${error instanceof Error ? error.message : String(error)}`);
      const view = new TerminalView(model, getTheme, () => geometry.height, () => this.workbench.keymap().hint("terminal.toggle"), failed);
      const handle = this.tui.showOverlay(view, {
        width: geometry.width,
        col: geometry.col,
        row: geometry.row,
        // a new size shows it again at the new geometry
        visible: () => {
          if (JSON.stringify(this.terminalGeometry()) !== key) {
            setImmediate(() => this.refresh());
          } else {
            // the same size
          }
          return true;
        },
      });
      this.terminalOverlay = { view, handle, geometry: key };
      this.tui.setFocus(view);
    } else if (model === undefined && shown !== undefined) {
      this.tui.setFocus(this.editorComponent ?? this.editor);
    } else {
      // no change
    }
  }

  private drawOverlays(screen: Screen): void {
    this.drawTerminal(screen);
    const component = screen.zones.componentOverlay;
    if (component?.componentId !== this.componentOverlay?.id) {
      this.componentOverlay?.handle.hide();
      this.componentOverlay = undefined;
      if (component !== undefined) {
        const view = this.bridgedView(component.componentId);
        this.componentOverlay = { id: component.componentId, handle: this.tui.showOverlay(view, { width: "80%", anchor: "center" }) };
        this.tui.setFocus(view);
      } else {
        this.tui.setFocus(this.editorComponent ?? this.editor);
      }
    } else {
      // the same component overlay, or none
    }
    const wanted = new Set(screen.zones.overlays);
    for (const [kind, handle] of this.overlayHandles) {
      if (!wanted.has(kind)) {
        handle.hide();
        this.overlayHandles.delete(kind);
        this.tui.setFocus(this.editorComponent ?? this.editor);
      } else {
        // still open
      }
    }
    for (const kind of wanted) {
      if (!this.overlayHandles.has(kind)) {
        this.overlayHandles.set(kind, this.showOverlay(kind, screen));
      } else {
        // open already
      }
    }
  }

  private showOverlay(kind: OverlayKind, screen: Screen): OverlayHandle {
    const theme = getTheme();
    switch (kind) {
      case "panel": {
        const panel = new HarnessPanel({
          tui: this.tui,
          theme: getTheme,
          sections: () => this.workbench.panel(),
          apply: (id) => void this.workbench.applyPanel(id).catch((error: unknown) => this.workbench.notify("error", error instanceof Error ? error.message : String(error))),
          edit: (id, text) => (id === "name" ? this.workbench.editSessionName(text) : undefined),
          leave: (id) => (id === "name" ? void this.workbench.commitSessionName() : undefined),
          close: () => this.workbench.closeOverlay("panel"),
          closes: (data) => this.workbench.keymap().globalActionOf(keyNameOf(data, this.workbench.keymap(), { kind: "panel" }) ?? "") === "panel.toggle",
        });
        const handle = this.tui.showOverlay(panel, { width: PANEL_WIDTH, minWidth: PANEL_MIN_WIDTH, anchor: "top-right" });
        this.tui.setFocus(panel);
        return handle;
      }
      case "tabs":
        return this.tui.showOverlay(this.strip, { width: LEFT_WIDTH, anchor: "top-left", nonCapturing: true });
      default:
        throw new Error(`unknown overlay: ${String(kind satisfies never)}`);
    }
  }

  /** The terminal's program status (OSC 7501): blocked while any session waits for the operator. */
  private updateProgramStatus(screen: Screen): void {
    const waiting = screen.tabs.some((tab) => tab.glyph === "◆");
    const running = screen.tabs.some((tab) => tab.glyph === "●");
    const status = waiting ? "blocked" : running ? "working" : "idle";
    if (status !== this.programStatus) {
      this.programStatus = status;
      this.setProgramStatus(waiting ? { state: "blocked", app: "harness", kind: "permission", message: "waiting for the operator" } : { state: status, app: "harness" });
    } else {
      // unchanged
    }
  }

  private setProgramStatus(status: Parameters<Terminal["setProgramStatus"]>[0]): void {
    try {
      this.tui.terminal.setProgramStatus(status);
    } catch {
      // a terminal without program status
    }
  }

  private async submit(text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed === "") {
      return;
    } else if (await this.workbench.clientCommand(trimmed, () => this.onQuit())) {
      this.editor.setText("");
    } else {
      this.editor.addToHistory(text);
      this.editor.setText("");
      const { mode, text: message } = modeOfText(text, this.screen?.agent?.state.variant ?? "advanced");
      await this.workbench.prompt(message, mode);
    }
  }

  /** The interface settings changed (here or in another window of this machine): drawn by them, `ui.theme` applied. */
  private followTheme(): void {
    if (this.client.ui.values !== this.settingsOf) {
      this.settingsOf = this.client.ui.values;
      this.settings = librarySettings(this.client.ui.values);
      if (this.workbench.keymap() !== this.installedKeys) {
        this.installedKeys = this.workbench.keymap();
        installKeybindings(this.installedKeys);
      } else {
        // the same keys
      }
      this.transcript.rebuild();
    } else {
      // the same settings
    }
    const name = this.uiTheme();
    if (name !== undefined && name !== this.themeApplied) {
      this.themeApplied = name;
      this.theme.setThemeSetting(name);
      // custom entries keep the colors they were made with: made again
      this.transcript.rebuild();
    } else {
      // the same theme
    }
  }

  /** `ui.theme` of this client's settings; undefined: the system's (from the terminal's colors). */
  private uiTheme(): string | undefined {
    const name = this.client.ui.get("ui.theme");
    return typeof name === "string" && name !== "" ? name : undefined;
  }

  /** What pi's interactive mode gives its transcript components, from this client's settings. */
  private transcriptOptions(): TranscriptOptions {
    const settings = (): SettingsManager => this.settings;
    const mermaid = mermaidTransformer(settings);
    return {
      markdownTheme: () => ({ ...getMarkdownTheme(), codeBlockIndent: this.settings.getCodeBlockIndent() }),
      outputPad: () => this.settings.getOutputPad(),
      transformers: () => [mermaid, ...this.renderers.markdownTransformers],
      tools: () => ({ showImages: this.settings.getShowImages(), imageWidthCells: this.settings.getImageWidthCells(), outputPad: this.settings.getOutputPad() }),
      cacheBlocks: () => {
        const limit = this.client.ui.get("ui.transcript.cacheBlocks");
        return typeof limit === "number" && limit > 0 ? limit : undefined;
      },
      openLink: (item, href) => {
        // another of harness's documents shows here too; any other link opens on this machine
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          this.openUrl(href);
        } else {
          void this.workbench.openDocumentLink(item, href);
        }
      },
    };
  }

  /** The editor's text (for tests and drivers). */
  editorText(): string {
    return this.editor.getText();
  }

  private onKey(data: string): { consume: boolean } | undefined {
    if (this.client.log.debugging) {
      // the bytes as the terminal sent them: the next key that misbehaves shows in the log
      this.client.log.debug("key", { bytes: JSON.stringify(data), read: readKey(data, this.workbench.keymap()), release: isKeyRelease(data) });
    } else {
      // keys are logged at debug only
    }
    if (isKeyRelease(data)) {
      // the terminal reports releases too (the kitty protocol): only presses act; pi-tui drops the
      // releases before the focused component itself
      return undefined;
    } else {
      // a press or a repeat
    }
    // keys and the wheel scroll the transcript: at its top, the older entries come next
    setImmediate(() => (this.screen !== undefined && this.screen.zones.main.kind === "transcript" ? this.loadOlderAtTop(this.screen) : undefined));
    const mode = modeOf({
      input: this.screen?.input ?? "editor",
      panel: this.overlayHandles.has("panel"),
      strip: this.stripFocused && this.strip.focused,
      terminal: this.terminalOverlay !== undefined && this.terminalOverlay.view.terminal.program.kind === "shell",
      prompt: this.terminalOverlay !== undefined && this.terminalOverlay.view.terminal.program.kind === "prompt",
      completing: this.editor.isShowingAutocomplete(),
    });
    const keymap = this.workbench.keymap();
    const routed = keymap.route(mode, keyNameOf(data, keymap, mode));
    if (routed.kind === "owner") {
      return undefined; // the editor's, the dialog's, the list's, the captor's
    } else if (routed.kind === "command") {
      void this.workbench.runCommand(routed.name, () => this.onQuit());
      return { consume: true };
    } else if (routed.action === "editor.newline") {
      return undefined; // the editor's own new line
    } else {
      void this.act(routed.action);
      return { consume: true };
    }
  }

  /** Ctrl+V: copied files, an image or text from the system clipboard, as pi pastes them (clipboard.ts). */
  private async paste(): Promise<void> {
    const tab = this.workbench.activeTab();
    const hub = tab?.hub ?? this.client.home;
    const session = tab?.sessionId ?? "unsorted";
    const target: PasteTarget = {
      local: hub === undefined || hub === this.client.home,
      upload: async (name, base64) => {
        if (hub === undefined) {
          throw new Error("no hub to keep the file");
        } else {
          return (await this.client.connection(hub).request("attachments_put", { session, name, base64 })).path;
        }
      },
    };
    try {
      const inserted = await clipboardInsert(this.clipboard, target, this.editor.getText().trimStart().startsWith("!"));
      if (inserted === undefined) {
        // an empty clipboard
      } else if (inserted.paths) {
        const cursor = this.editor.getCursor();
        const line = this.editor.getText().split("\n")[cursor.line] ?? "";
        this.editor.insertTextAtCursor(spaced(inserted.text, line[cursor.col - 1] ?? "", line[cursor.col] ?? ""));
      } else {
        this.editor.insertTextAtCursor(inserted.text);
      }
      this.tui.requestRender();
    } catch (error) {
      this.workbench.notify("error", `Failed to paste from clipboard: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * An action, from a key or the panel: the TUI's own (quitting, its editor, the strip), else the
   * workbench's. One that fails is told in the window and logged: the window (and the hub it may
   * hold) goes on.
   */
  async act(action: ActionId): Promise<void> {
    try {
      await this.perform(action);
    } catch (error) {
      this.client.log.warn("action_failed", { action, error: error instanceof Error ? error.message : String(error) });
      this.workbench.notify("error", error instanceof Error ? error.message : String(error));
    }
  }

  private async perform(action: ActionId): Promise<void> {
    if (action === "app.quit") {
      this.onQuit();
    } else if (action === "editor.submit") {
      // the app submits: pi-tui's editor would take Alt+Enter for a new line
      const text = this.editor.getExpandedText();
      this.editor.setText("");
      await this.submit(text);
    } else if (action === "editor.newline") {
      this.editor.insertTextAtCursor("\n");
    } else if (action === "clipboard.paste") {
      await this.paste();
    } else if (action === "transcript.pageUp" || action === "transcript.pageDown") {
      // a page, its last lines kept in sight
      const page = Math.max(1, (this.transcriptScroll.viewportHeight || this.tui.terminal.rows) - PAGE_OVERLAP);
      this.transcriptScroll.scrollBy(action === "transcript.pageUp" ? -page : page);
      this.tui.requestRender();
    } else if (action === "transcript.top") {
      await this.transcriptTop();
    } else if (action === "transcript.bottom") {
      this.transcriptScroll.scrollToEnd();
      this.tui.requestRender();
    } else if (action === "strip.tabs") {
      if (this.stripFocused) {
        this.leaveStrip();
      } else {
        this.enterStrip();
      }
    } else {
      if (action === "transcript.search") {
        this.keepScroll(); // where the view is now: Esc returns there
      } else {
        // the workbench's own
      }
      await this.workbench.act(action);
      if (action === "tabs.new" || action === "tabs.open" || action.startsWith("tabs.")) {
        await this.loadCompletions().catch(() => undefined);
      } else {
        // the same session
      }
    }
  }

  /** A strip row opened (Enter, a click): a hub, `+ add`, a session, `+ new`, an item. */
  private async openStripRow(row: StripRow): Promise<void> {
    switch (row.kind) {
      case "hub":
        // the keyboard stays: the hub's sessions are what comes next
        await this.workbench.chooseHub(row.hub.name);
        break;
      case "add":
        this.leaveStrip();
        this.workbench.pairHub();
        break;
      case "tab":
        this.leaveStrip();
        await this.workbench.gotoTab(row.tab.index);
        await this.loadCompletions().catch(() => undefined);
        break;
      case "new":
        this.leaveStrip();
        await this.workbench.act("tabs.new");
        break;
      case "item": {
        const tab = this.workbench.activeTab();
        this.leaveStrip();
        if (tab !== undefined) {
          this.workbench.select(tab, row.item.id);
        } else {
          // no session
        }
        break;
      }
      default:
        throw new Error(`unknown strip row: ${JSON.stringify(row satisfies never)}`);
    }
  }

  /** Whether the keyboard is in the strip (Ctrl/Alt+S). */
  private stripFocused = false;

  /** The keyboard into the strip; hidden on a narrow screen, it comes over it first. */
  private enterStrip(): void {
    this.leaveStrip();
    const hidden = this.tui.terminal.columns < LEFT_STRIP_MIN;
    if (hidden && !(this.screen?.zones.overlays.includes("tabs") ?? false)) {
      this.workbench.toggleOverlay("tabs");
    } else {
      // shown already
    }
    this.stripFocused = true;
    this.strip.enter();
    this.tui.setFocus(this.strip);
    this.tui.requestRender();
  }

  /** The keyboard back to the editor zone; an overlaid strip goes away. */
  private leaveStrip(): void {
    if (this.stripFocused) {
      this.stripFocused = false;
      if (this.screen?.zones.overlays.includes("tabs") === true) {
        this.workbench.toggleOverlay("tabs");
      } else {
        // the strip stays in its column
      }
      this.tui.setFocus(this.editorComponent ?? this.editor);
      this.tui.requestRender();
    } else {
      // the keyboard is not in a strip
    }
  }

  /** Completion of commands and files for the active session: the clients' one model, files from its hub. */
  async loadCompletions(): Promise<void> {
    this.editor.setAutocompleteProvider(new HubAutocompleteProvider(this.workbench.completionSource()));
  }

  get markdownTheme() {
    return getMarkdownTheme();
  }

  get ui(): TUI {
    return this.tui;
  }
}

/** The themes the TUI can draw: pi's own and the user's (`~/.harness/agent/themes/*.json`). */
export function clientThemes(home: string): string[] {
  const dir = join(layoutOf(home).agent, "themes");
  const own = existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length)) : [];
  return ["dark", "light", ...own.sort()];
}
