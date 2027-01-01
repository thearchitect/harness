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
  getCellDimensions,
  Input,
  isKeyRelease,
  isKittyProtocolActive,
  ProcessTerminal,
  Text,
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
import type { ActionId } from "#client/input/actions.ts";
import { libraryKeybindings } from "#client/input/library-keys.ts";
import { installKeybindings } from "#extension/presentation/tui/keybindings.ts";
import { componentBytes } from "#client/component-keys.ts";
import { modeOf, type Mode } from "#client/input/modes.ts";
import { readKey } from "./key-read.ts";
import { DEFAULT_KEYMAP, type Keymap } from "#client/input/policy.ts";
import { LEFT_STRIP_MIN } from "#client/workbench/screen.ts";
import { type EditorZone, type OverlayKind, type Screen, type StatusLine, type Tab, type TabKey, type Workbench } from "#client/workbench/workbench.ts";
import type { ScrollAnchor, TabView } from "#client/workbench/view-state.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { modeOfText } from "#protocol/modes.ts";
import { IdleWatch, IDLE_MARKS_ENV } from "./idle.ts";
import { layoutOf } from "#protocol/layout.ts";
import { uiTheme } from "#protocol/ui-theme.ts";
import { modeColor } from "#extension/presentation/modes.ts";
import { GateDialog, selectListTheme } from "#extension/presentation/tui/gate.ts";
import { SecretDialog } from "#extension/presentation/tui/secret.ts";
import { choiceDialog, piDialog } from "#extension/presentation/tui/dialogs.ts";
import { ActionLines, Lines, SideStrip, VRule, Workspace, type StripRow } from "./columns.ts";
import { OutputView } from "./output-view.ts";
import { NewSessionView } from "./new-session.ts";
import { Footer } from "./footer.ts";
import type { Renderers } from "./presentation.ts";
import { HarnessPanel, PANEL_MIN_WIDTH, PANEL_WIDTH } from "./panel.ts";
import { hintLine, PickerView } from "./picker.ts";
import { LoginView } from "./login.ts";
import { HubDialogView } from "./hub-dialog.ts";
import { KeysDialogView } from "./keys-dialog.ts";
import { MainScroll, MainSlot } from "./main-area.ts";
import { TaskHeadingView, TaskViewKeys } from "./task-heading.ts";
import { TerminalView } from "./terminal-view.ts";
import type { TerminalModel } from "#client/model/terminal-model.ts";
import { CallbackListener } from "./callback-listener.ts";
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
import { clipboardInsert, type Clipboard, type PasteTarget } from "./clipboard.ts";
import { spaced } from "#client/input/paste.ts";
import { copyToClipboard, getTheme, openBrowser, systemClipboard, themeController, themeHexColors, type ThemeController } from "./pi-internals.ts";
import { Diagrams } from "./mermaid.ts";
import { openDiagramWorker, type DiagramChannel } from "./diagram-client.ts";
import type { ImageChannel } from "./image-client.ts";
import { TranscriptImages } from "./images.ts";
import { usePlaceholders } from "./kitty-placeholders.ts";
import { WindowTui } from "./window-tui.ts";
import { mermaidModeOf } from "#client/diagrams/block.ts";
import type { DiagramColors } from "#client/diagrams/mermaid.ts";

// the strips: narrow, the transcript has the width
const LEFT_WIDTH = 18;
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
  /** The port a sign-in's way back listens on for its own (callback-listener.ts): the same by default; any free one in a test. */
  callbackPort?: (port: number) => number;
  /** Where the transcript's Mermaid diagrams are drawn (a fake in tests): their own thread by default. */
  diagrams?: DiagramChannel;
  /** Where the transcript's images are transcoded and kept (image-client.ts: their own thread, the client's cache). */
  images: ImageChannel;
};

/**
 * A key's name in a mode, as the policy reads it (key-read.ts): its character's, its place's, the
 * place guessed for it — the first the keymap has a key for (Keymap.resolve).
 */
export function keyNameOf(data: string, keymap: Keymap = DEFAULT_KEYMAP, mode: Mode = CHAT_MODE): string | undefined {
  return keymap.resolve(readKey(data, keymap), mode);
}

const CHAT_MODE: Mode = { kind: "chat", completing: false };

const COMPONENT_MODE: Mode = { kind: "capture", owner: "component" };

/**
 * A terminal's key as an extension's component gets it: a key the operator added to an action, as
 * that action's default (the component knows the default keys alone); any other input as it came.
 */
export function componentBytesOf(data: string, keymap: Keymap): string {
  return componentBytes(keymap, keyNameOf(data, keymap, COMPONENT_MODE), data);
}

/** Lines of the page before kept in sight when PgUp/PgDn turn it (pi-tui's own overlap). */
const PAGE_OVERLAP = 4;

/** Whether two keys name the same session (or both none). */
function sameKey(a: TabKey | undefined, b: TabKey | undefined): boolean {
  return a === undefined || b === undefined ? a === b : a.hub === b.hub && a.sessionId === b.sessionId;
}

/**
 * Whether the session shown's transcript takes its scroll: its model is here, and a tab's own session
 * has its agent (a subagent's is drawn as its model is, its agent gone or not).
 */
function scrollable(screen: Screen): boolean {
  const own = screen.tab !== undefined && sameKey(screen.tab, screen.session);
  return screen.agent !== undefined && (!own || screen.tab?.agent !== undefined);
}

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
  private readonly tui: WindowTui;
  /** The separator's name field shown, and what had the keyboard before it took it. */
  private naming: { field: Component; before: Component | null } | undefined;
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
  /** The transcript's Mermaid fences, drawn on their thread. */
  private readonly diagrams: Diagrams;
  /** The tool results' images in kitty, transcoded on their thread. */
  private readonly images: TranscriptImages;
  /** The theme's colours of a diagram's image, for the theme they were taken from. */
  private diagramColors: { theme: string | undefined; colors: Omit<DiagramColors, "dark">; key: string } | undefined;
  private prefillApplied: string | undefined;
  private urlOpened: string | undefined;
  private readonly openUrl: (url: string) => void;
  private readonly callbackListener: CallbackListener;
  private aheadTimer: NodeJS.Timeout | undefined;
  private readonly copyText: (text: string) => Promise<void>;
  private themeApplied: string;
  /** A command task's output: the window of its lines, scrolled by its own model (output-view.ts). */
  private readonly taskOutput: OutputView;
  /** What stays above the main area's scroll: a subagent's line over its transcript, a task's heading over its output. */
  private readonly mainHeading = new MainSlot();
  private readonly sessionHeading = new Lines();
  private readonly taskHeading = new TaskHeadingView(getTheme);
  /** The keys of a command's view (it has no field): its output scrolled, Esc back to the session. */
  private readonly taskKeys: TaskViewKeys;
  /** A command's view is shown: its output takes the window down to its bottom (EditorZone `none`). */
  private bare = false;
  private readonly mainArea = new MainSlot();
  private readonly aboveEditor = new Container();
  /** The blank line after the transcript, the queue, the run going on. */
  private readonly aboveLines = new ActionLines((line) => getTheme().bg("userMessageBg", line));
  /** The window's own lines, the extensions' widgets next to the field. */
  private readonly nearEditor = new ActionLines((line) => getTheme().bg("userMessageBg", line));
  private readonly editorZone = new Container();
  private readonly footer: Footer;
  /** The extensions' statuses, last under the footer. */
  private readonly extensionStatus = new Lines();
  /** The active tab's editor: each tab has its own (its cursor, undo, history, pasted blocks). */
  private editor: Editor;
  private readonly editors = new Map<string, Editor>();
  /** The version of each tab's draft its editor took last (drafts.ts): another one puts the model's text in. */
  private readonly fieldVersions = new Map<string, number>();
  /** The tab shown now (`node/sessionId`), whose editor is in use. */
  private shownTab: TabKey | undefined;
  /** The session shown now (the tab's own, or a subagent's in it), whose transcript's scroll is in use. */
  private shownSession: TabKey | undefined;
  /** The scroll of a session that came back, applied once its transcript is drawn. */
  private pendingScroll: ScrollAnchor | undefined;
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
    installKeybindings(libraryKeybindings(this.installedKeys));
    this.settings = librarySettings(options.client.ui.values);
    this.settingsOf = options.client.ui.values;
    this.client = options.client;
    this.clipboard = options.clipboard ?? systemClipboard;
    // every link the window opens goes this way: one of a sign-in on another machine's hub starts its way back
    const open = options.openUrl ?? openBrowser;
    this.openUrl = (url) => {
      this.workbench.openingLink(url);
      open(url);
    };
    this.copyText = options.copyText ?? copyToClipboard;
    this.workbench = options.workbench;
    // actions chosen in the panel act as their keys do
    this.workbench.uiAct = (action) => this.act(action);
    // a sign-in on another machine's hub: the browser's way back comes through this machine
    this.callbackListener = new CallbackListener({
      relay: (key, target) => this.workbench.relay(key, target),
      busy: (key) => this.workbench.relayBusy(key),
      ...(options.callbackPort !== undefined ? { port: options.callbackPort } : {}),
    });
    this.renderers = options.renderers;
    this.cwd = options.cwd;
    this.onQuit = options.onQuit;
    const terminal = options.terminal ?? new ProcessTerminal();
    this.tui = new WindowTui(terminal, true, undefined, { mouse: true });
    // a press anywhere but on the separator's name field closes it, its name as it was
    this.tui.onPress = (event) => {
      if (this.screen?.naming !== undefined && !this.strip.onNameField(event.screenX, event.screenY)) {
        this.workbench.closeSeparatorName();
      } else {
        // no name typed, or the press is its field's own
      }
    };
    // when the window is idle: for tests, never for time (idle.ts)
    this.idle = new IdleWatch(this.tui, terminal, this.workbench, process.env[IDLE_MARKS_ENV] === "1" && options.terminal === undefined ? { input: process.stdin } : undefined);
    // a tab's scroll being put back (its entry drawn, older ones loading) is the window's own waiting
    // (a scroll waits for its transcript's agent: until it comes, that is what the window waits on)
    this.idle.waitingOn = () => {
      const transcript = this.screen !== undefined && scrollable(this.screen) && this.screen.zones.main.kind === "transcript";
      const restoring = transcript && (this.pendingScroll !== undefined || (this.transcript.waiting && this.screen?.agent?.complete === false));
      // what the transcript shows, still to be told: its window follows it; a diagram asked for, still to come
      return [...(this.refreshDue ? ["redraw"] : []), ...(restoring ? ["scroll"] : []), ...(this.transcript.sightDue ? ["window"] : []), ...(this.diagrams.waiting ? ["diagrams"] : []), ...(this.images.waiting ? ["images"] : [])];
    };
    // the theme as pi applies it (before any component draws): the client's UI theme (dark unless
    // chosen); pi's system theme, when chosen, from the terminal's colors with light/dark followed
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
      name: (id) => this.workbench.openSeparatorName(id),
      applyName: (id, text) => this.workbench.nameSeparator(id, text),
      cancelName: () => this.workbench.closeSeparatorName(),
    });
    this.diagrams = new Diagrams({
      channel: options.diagrams ?? openDiagramWorker(),
      settings: () => ({
        mode: mermaidModeOf(this.client.ui.get("ui.mermaid")),
        source: this.client.ui.get("ui.mermaid.source") === true,
        // an image where the terminal draws the transcript's images as placeholders, and the settings let it
        images: this.client.ui.get("ui.mermaid.images") !== false && this.settings.getShowImages() && usePlaceholders(),
      }),
      theme,
      colors: () => this.diagramColorsOf(getTheme().name),
      cell: () => getCellDimensions(),
      pad: () => this.settings.getOutputPad(),
      redraw: (owners) => this.transcript.redrawDiagrams(owners),
      note: (event, fields) => this.client.log.info(event, fields),
    });
    this.images = new TranscriptImages({
      channel: options.images,
      redraw: (owners) => this.transcript.redrawImages(owners),
      note: (level, event, fields) => this.client.log[level](event, fields),
      fallback: (text) => getTheme().fg("toolOutput", text),
    });
    this.transcript = new TranscriptView(this.tui, theme, this.renderers, this.cwd, this.transcriptOptions());
    // a file found changed or gone: its row says so
    this.workbench.files?.onChange(() => this.transcript.filesChanged());
    this.taskKeys = new TaskViewKeys({
      scroll: (lines) => {
        // a task in a terminal scrolls its history (up: back); a command's output scrolls the main area
        if (this.taskTerminal !== undefined) {
          this.taskTerminal.view.terminal.scroll(-lines);
        } else {
          this.transcriptScroll.scrollBy(lines);
        }
        this.tui.requestRender();
      },
      page: (direction) => void this.act(direction < 0 ? "transcript.pageUp" : "transcript.pageDown"),
      edge: (edge) => {
        if (edge === "start") {
          this.transcriptScroll.scrollToStart();
        } else {
          this.transcriptScroll.scrollToEnd();
        }
        this.tui.requestRender();
      },
      back: () => {
        const tab = this.workbench.activeTab();
        if (tab !== undefined) {
          this.workbench.select(tab, "session");
        } else {
          // no session: nothing to go back to
        }
      },
    });
    this.footer = new Footer(theme);
    this.editor = this.newEditor();
    this.mainArea.show(this.transcript);
    this.aboveEditor.addChild(this.aboveLines);
    this.aboveEditor.addChild(this.nearEditor);
    this.editorZone.addChild(this.editor);

    this.transcriptScroll = new MainScroll(
      this.mainArea,
      () => this.tui.requestRender(),
      () => this.tui.requestRender(),
    );
    // the transcript's model decides where it is seen: the scroll view tells its height and shows that place
    const scroll = {
      height: () => this.transcriptScroll.viewportHeight || this.tui.terminal.rows,
      place: (top: number, following: boolean) => this.transcriptScroll.place(top, following),
    };
    this.transcript.attach(scroll);
    // a task's output too, its window told what it shows
    this.taskOutput = new OutputView(getTheme, scroll, (key, sight) => this.workbench.seeOutput(key, sight), () => this.tui.requestRender());
    const main = new VStack([
      { component: this.mainHeading, basis: "auto", shrink: 1 },
      { component: this.transcriptScroll, basis: 0, grow: 1, minSize: 3 },
      // a command's view: its output down to the window's bottom, nothing of the chat under it
      { component: this.aboveEditor, basis: "auto", visible: () => !this.bare },
      { component: this.editorZone, basis: "auto", shrink: 1, minSize: 3, visible: () => !this.bare },
      { component: this.footer, basis: "auto", visible: () => !this.bare },
      { component: this.extensionStatus, basis: "auto", visible: () => !this.bare },
    ]);
    const left = (viewport: { width: number }): boolean => viewport.width >= LEFT_STRIP_MIN;
    this.tui.setLayoutRoot(
      new Workspace(
        [
          { component: this.strip, basis: LEFT_WIDTH, visible: left },
          { component: new VRule(theme, () => this.tui.terminal.rows), basis: 1, visible: left },
          { component: main, basis: 0, grow: 1 },
        ],
        // the pointer over anything else: no strip row lit
        () => this.strip.clearHover() || this.aboveLines.clearHover() || this.nearEditor.clearHover() || this.transcript.clearHover(),
      ),
    );
    this.tui.addInputListener((data) => this.onKey(data));
    // the model changes as often as it does; the window draws it once for all the changes of a turn
    // of the event loop (as the app once a frame)
    this.client.onChange(() => {
      if (!this.refreshDue) {
        this.refreshDue = true;
        setImmediate(() => {
          this.refreshDue = false;
          this.refresh();
        });
      } else {
        // a redraw is coming: it draws this change too
      }
    });
  }

  /** A redraw asked for by the model's changes, not done yet. */
  private refreshDue = false;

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
    // what the window shows: a session (its agent followed, or started in the background: `starting...`
    // meanwhile), or the choice of a new session's folder
    await this.workbench.showStart();
    this.refresh();
  }

  stop(): void {
    this.turnSpinner(false);
    this.theme.dispose();
    this.setProgramStatus({ state: "clear" });
    this.callbackListener.stop();
    void this.diagrams.close();
    void this.images.close();
    this.tui.stop();
  }

  /** A theme's colours of a diagram's image (the page's background under it, the card's fill), kept while the theme is. */
  private diagramColorsOf(theme: string | undefined): { colors: Omit<DiagramColors, "dark">; key: string } {
    const known = this.diagramColors;
    if (known !== undefined && known.theme === theme) {
      return known;
    } else {
      const hex = themeHexColors(theme);
      const pick = (name: string): string => hex[name] ?? "#808080";
      const colors = { background: pick("pageBg"), text: pick("text"), border: pick("borderMuted"), fill: pick("cardBg"), line: pick("accent"), accent: pick("accent") };
      const made = { theme, colors, key: Object.values(colors).join(",") };
      this.diagramColors = made;
      return made;
    }
  }

  /** The mode the editor's border shows, from the text as it is now (each draw: typing `!` recolors it). */
  /** The mode the editor's border shows now (for tests and drivers). */
  borderMode(): ReturnType<typeof modeOfText>["mode"] {
    return this.editorMode();
  }

  /** A tab's field (none: the window's before any session). */
  private newEditor(tab?: { hub: string; sessionId: string }): Editor {
    return new ChatEditor(
      this.tui,
      { borderColor: (text) => modeColor(this.editorMode(), getTheme().getColorMode(), text), selectList: selectListTheme(getTheme()) },
      {
        border: (text) => getTheme().fg("border", text),
        dim: (text) => getTheme().fg("dim", text),
        scrollOff: () => this.workbench.scrollOff().vertical,
        submit: () => void this.act("editor.submit"),
        locked: () => tab !== undefined && this.workbench.draftLocked(tab),
        typedLocked: () => this.workbench.notify("info", "the message is open in the prompt editor: it comes back when the editor closes"),
        pasteFile: (text) => (tab !== undefined ? this.workbench.pasteFile(tab, text) : Promise.reject(new Error("open a session to paste into"))),
        pasteFailed: (error) => this.workbench.notify("error", `the paste was not kept: ${error instanceof Error ? error.message : String(error)}`),
      },
    );
  }

  /**
   * Another tab comes to the screen: the one leaving keeps its scroll, the coming one gets its own
   * editor (made with its draft the first time) and its scroll back.
   */
  private switchTab(tab: Tab | undefined): void {
    this.shownTab = tab !== undefined ? { hub: tab.hub, sessionId: tab.sessionId } : undefined;
    const key = tab !== undefined ? `${tab.hub}/${tab.sessionId}` : "";
    let editor = this.editors.get(key);
    if (editor === undefined) {
      editor = this.newEditor(tab);
      const field = tab !== undefined ? this.workbench.draftField(tab) : { text: "", version: 0 };
      editor.setText(field.text);
      this.fieldVersions.set(key, field.version);
      const made = editor;
      made.onChange = () => {
        // the field is the whole message: what is typed is the tab's draft
        if (tab !== undefined) {
          this.workbench.setDraft(tab, made.getText());
        } else {
          // no session: nothing to keep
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
    void this.loadCompletions().catch(() => undefined);
  }

  /**
   * Another session comes to the screen (another tab's, or a subagent's in the same tab): the one
   * leaving keeps its scroll, the coming one gets its own back.
   */
  private switchSession(session: TabKey | undefined, view: TabView | undefined): void {
    this.keepScroll();
    this.shownSession = session;
    this.pendingScroll = view?.scroll ?? "follow";
  }

  /** Where the shown session's transcript is: following its end, or the entry at its top. */
  private keepScroll(): void {
    const shown = this.shownSession;
    if (shown === undefined || this.pendingScroll !== undefined || this.transcriptScroll.driver !== this.transcript) {
      return; // nothing shown, its scroll not applied yet, or its transcript not drawn
    } else {
      this.workbench.updateView(shown, { scroll: this.transcript.anchor });
    }
  }

  /**
   * A session's scroll back: the end it followed, or its entry at the top — the transcript's model
   * takes the view there, waiting for the entry while it is not loaded (its session's ranges read
   * meanwhile). A tab's own session waits for its agent; a subagent's is drawn as its model is.
   */
  private restoreScroll(screen: Screen): void {
    const anchor = this.pendingScroll;
    if (anchor === undefined || !scrollable(screen)) {
      return; // nothing to restore, or nothing shown yet
    } else {
      // not in the window: the view waits for it, and what it shows (its entry wanted) moves the window there
      this.pendingScroll = undefined;
      this.transcript.jump(anchor === "follow" ? "end" : { key: anchor.key, offset: anchor.offset });
    }
  }

  /** Keeps the window's state now: the shown tab's scroll and every draft (on quitting). */
  async keepWindow(): Promise<void> {
    this.keepScroll();
    await Promise.all([this.workbench.saveViews(), this.workbench.flushDrafts()]);
  }

  /**
   * Each tab's field takes the text its draft's model put in (drafts.ts: another device's text when
   * the field held nothing of its own, the winner's after a conflict, the prompt editor's, the
   * queue's) — an undoable step; what is typed here the model has already.
   */
  private followDrafts(): void {
    for (const tab of this.workbench.tabs()) {
      const key = `${tab.hub}/${tab.sessionId}`;
      const editor = this.editors.get(key);
      const field = this.workbench.draftField(tab);
      if (editor !== undefined && field.version !== this.fieldVersions.get(key)) {
        this.fieldVersions.set(key, field.version);
        editor.setText(field.text);
      } else {
        // not made yet, or the field has the model's text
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
    this.callbackListener.follow(screen.relays);
    if (screen.prefill !== undefined && screen.prefill.key !== this.prefillApplied) {
      this.prefillApplied = screen.prefill.key;
      this.editor.setText(screen.prefill.text);
    } else {
      // the editor has it already
    }
    // what is shown and finished is seen: the model's reaction (Workbench.seeShown), never the drawing's
    const tab = screen.tab;
    if (!sameKey(tab, this.shownTab)) {
      this.switchTab(tab);
    } else {
      // the same tab
    }
    if (!sameKey(screen.session, this.shownSession)) {
      this.switchSession(screen.session, screen.view);
    } else {
      // the same session
    }
    this.followDrafts();

    this.strip.content = {
      hubs: screen.hubs,
      hub: screen.hub,
      tabs: screen.tabs,
      sessions: screen.sessions,
      naming: screen.naming,
      active: screen.active,
      newSession: screen.newSession !== undefined,
      items: screen.items,
      selected: screen.selected,
    };
    const footer = screen.zones.footer;
    this.bare = screen.zones.editor.kind === "none";
    if (footer !== undefined) {
      this.footer.model = footer.agent;
      this.footer.hub = footer.hub;
      this.footer.account = footer.account;
      this.footer.menuKey = footer.menuKey;
    } else {
      // a command's view: no footer
    }
    setLineFieldScrollOff(this.workbench.scrollOff().horizontal);

    this.drawMain(screen);
    this.drawAboveEditor(screen);
    this.drawEditorZone(screen.zones.editor);
    this.extensionStatus.lines = screen.zones.extensionStatus !== undefined ? [theme.fg("dim", ` ${screen.zones.extensionStatus}`)] : [];
    this.drawOverlays(screen);
    this.followNaming();
    this.updateProgramStatus(screen);
    this.tui.requestRender();
    this.drawAhead();
  }

  /**
   * The keyboard follows the separator's name field: it takes it when it opens, and gives it back to
   * what had it when it closes (unless something else took it meanwhile: a dialog that hid it).
   */
  private followNaming(): void {
    const field = this.strip.nameField();
    const shown = this.naming;
    if (field === shown?.field) {
      // the same field, or none still
    } else if (field !== undefined) {
      this.naming = { field, before: shown?.before ?? this.tui.getFocusedComponent() };
      this.tui.setFocus(field);
    } else if (shown !== undefined && this.tui.getFocusedComponent() === shown.field) {
      this.naming = undefined;
      this.tui.setFocus(shown.before ?? this.editor);
    } else {
      this.naming = undefined; // something else has the keyboard already
    }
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
    this.mainHeading.show(this.sessionHeading);
    this.sessionHeading.lines = []; // a session opened from the tasks block sets its own, a task's view its heading
    this.taskTerminal = undefined; // a task in a terminal's view sets it
    switch (main.kind) {
      case "transcript": {
        // a subagent's session: its line above its transcript, and the way back to its tab's own
        this.sessionHeading.lines = main.heading !== undefined ? [getTheme().fg("dim", ` ${main.heading} · ${this.workbench.keymap().hint("items.prev")} back`)] : [];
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
          this.transcript.jump({ key });
        } else {
          // nothing to bring into sight
        }
        break;
      }
      case "task": {
        // its heading stays, its output scrolls under it
        this.taskHeading.heading = main.heading;
        this.mainHeading.show(this.taskHeading);
        if (main.terminal !== undefined) {
          // a task in a terminal: its live screen in the same frame as a session's terminal; taken over, it has the keyboard
          const view = this.taskTerminalView(main.terminal, main.taskId, main.task?.name);
          this.swapMain(view);
          this.taskTerminal = { view, captured: main.captured };
          if (main.captured) {
            this.tui.setFocus(view);
          } else if (view.focused) {
            this.tui.setFocus(this.taskKeys);
          } else {
            // the task view's keys have it (the editor zone's `none`)
          }
          break;
        } else {
          // a command's lines
        }
        this.taskOutput.show(main.output);
        this.swapMain(this.taskOutput);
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

  /** The view of the task in a terminal shown, and whether the operator took it over. */
  private taskTerminal: { view: TerminalView; captured: boolean } | undefined;
  private taskTerminalViews = new WeakMap<TerminalModel, TerminalView>();

  /** The view of a task's terminal: one per terminal, drawn as tall as the task's screen and its frame, or the room the main area has. */
  private taskTerminalView(model: TerminalModel, taskId: string, name: string | undefined): TerminalView {
    const known = this.taskTerminalViews.get(model);
    if (known !== undefined) {
      return known;
    } else {
      const room = (): number => {
        const viewport = this.transcriptScroll.viewportHeight;
        return viewport > 0 ? Math.min(model.rows + 2, viewport) : model.rows + 2;
      };
      const view = new TerminalView(model, getTheme, room, () => this.workbench.keymap().hint("terminal.toggle"), {
        title: name !== undefined && name !== "" ? `${taskId} · ${name}` : taskId,
        captured: () => this.taskTerminal?.view === view && this.taskTerminal.captured,
        take: () => this.workbench.takeTask(true),
      });
      this.taskTerminalViews.set(model, view);
      return view;
    }
  }

  private swapMain(component: Component): void {
    this.mainArea.show(component);
    // the transcript's model decides its place; other components keep the scroll view's own
    this.transcriptScroll.driver = component === this.transcript ? this.transcript : component === this.taskOutput ? this.taskOutput : undefined;
  }

  /** Transcript blocks drawn so far (tests check that a frame's work does not grow with the session). */
  get blockDraws(): number {
    return this.transcript.blockDraws;
  }

  /** The transcript's lines as laid out (gaps as high as their estimates), and its scroll to a line as its scroll bar takes it (tests drive the bar so). */
  get transcriptLines(): number {
    return this.transcript.height;
  }

  scrollTranscriptTo(line: number): void {
    this.transcriptScroll.scrollTo(line);
    this.tui.requestRender();
  }

  /** Where the transcript is seen: following its end, or an entry's line at its top (tests check what moves it). */
  get transcriptAnchor(): ScrollAnchor {
    return this.transcript.anchor;
  }

  /** Whether the background drew every transcript block it has (nothing is due). */
  get drawnAhead(): boolean {
    return this.aheadTimer === undefined;
  }

  /** Ctrl+Home: the transcript's first line (the window moves there as the view shows it). */
  private transcriptTop(): void {
    this.transcript.jump("start");
  }

  /** The last Screen.reveal scrolled to. */
  private revealed: number | undefined;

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
      const offset = this.transcript.matchOffset(search.current);
      if (offset !== undefined) {
        this.centered = search.center;
        this.transcript.jump({ key: search.current, offset, align: "center" });
      } else if (!this.transcript.waiting) {
        // its block is outside the window: the view waits for it (the window moves there), the next screen centers it
        this.transcript.jump({ key: search.current, align: "center" });
      } else {
        // waiting for its block, or nothing is drawn yet: the next screen tries again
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
    const queue = above.queue.length > 0 ? [...above.queue.map((text) => theme.fg("dim", ` ⤷ steer: ${text}`)), theme.fg("dim", `   ${above.queueHint}`)] : [];
    const running = above.running !== undefined ? [modeColor(mode, theme.getColorMode(), ` ${spinnerFrame(Date.now())} ${above.running}`)] : [];
    // what changed of what the session loaded: it stays until a reload (a click reloads)
    const changed = above.changed !== undefined ? [theme.fg("warning", ` ${above.changed}`)] : [];
    const edit = (): void => void this.act("queue.edit");
    const reload = (): void => void this.act("resources.reload");
    this.aboveLines.lines = [...blank, ...queue, ...running, ...changed];
    this.aboveLines.actions = [...blank.map(() => undefined), ...queue.map(() => edit), ...running.map(() => undefined), ...changed.map(() => reload)];
    this.turnSpinner(above.running !== undefined);
    // a line about a row of the panel opens it by a click
    this.nearEditor.lines = [...above.status.map((line) => statusColor(theme, line)), ...above.widgets];
    this.nearEditor.actions = above.status.map(({ panel }) => (panel !== undefined ? () => this.workbench.openPanel(panel.id, { hub: panel.hub }) : undefined));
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
                : zone.kind === "none"
                ? "none"
                : zone.kind === "search"
                  ? "search"
                  : `picker:${zone.picker.id}:${zone.picker.scope ?? 0}`;
    if (id === this.editorShown) {
      return;
    } else {
      this.editorShown = id;
      // what the zone showed ends: a running ask_user prompt stops; a login's callback stops listening
      (this.editorComponent as { dispose?: () => void } | undefined)?.dispose?.();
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
        case "search": {
          const actions = { query: (text: string) => this.workbench.setSearch(text), step: (direction: 1 | -1) => this.workbench.stepSearch(direction), end: (how: "stay" | "back") => this.workbench.endSearch(how) };
          const count = (): string => (this.screen?.zones.editor.kind === "search" ? searchCount(getTheme(), this.screen.zones.editor.search) : "");
          this.showDialog(new SearchDialog(getTheme, zone.search, actions), () => "search", count);
          break;
        }
        case "none":
          // a command's view: its keys hold the keyboard, the zone draws nothing
          this.editorComponent = undefined;
          this.editorZone.addChild(this.taskKeys);
          this.tui.setFocus(this.taskKeys);
          break;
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
      (data) => void this.workbench.componentInput(componentId, componentBytesOf(data, this.workbench.keymap())),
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
    const below = this.bare ? 0 : this.footer.render(columns).length + this.extensionStatus.render(columns).length;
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
      const view = new TerminalView(model, getTheme, () => geometry.height, () => this.workbench.keymap().hint("terminal.toggle"));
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
          view: () => this.workbench.panelView(),
          move: (delta) => this.workbench.movePanel(delta),
          turn: (delta) => this.workbench.turnPanel(delta),
          showTab: (tab) => this.workbench.showPanelTab(tab),
          select: (cursor) => this.workbench.selectPanel(cursor),
          apply: (id) => void this.workbench.applyPanel(id).catch((error: unknown) => this.workbench.notify("error", error instanceof Error ? error.message : String(error))),
          edit: (id, text) => (id === "name" ? this.workbench.editSessionName(text) : undefined),
          submit: (id, text) => void this.workbench.submitPanelField(id, text),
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
      const { mode, text: message } = modeOfText(text);
      if (this.screen?.zones.main.kind === "transcript") {
        this.transcript.jump("end"); // the message sent and its answer in sight
      } else {
        // a task or a subagent shown: it stays
      }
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
        installKeybindings(libraryKeybindings(this.installedKeys));
      } else {
        // the same keys
      }
      this.transcript.rebuild();
    } else {
      // the same settings
    }
    const name = this.uiTheme();
    if (name !== this.themeApplied) {
      this.themeApplied = name;
      this.theme.setThemeSetting(name);
      // custom entries keep the colors they were made with: made again
      this.transcript.rebuild();
    } else {
      // the same theme
    }
  }

  /** The theme of this client's settings (`ui.theme`, dark without it). */
  private uiTheme(): string {
    return uiTheme(this.client.ui.values);
  }

  /** What pi's interactive mode gives its transcript components, from this client's settings. */
  private transcriptOptions(): TranscriptOptions {
    return {
      markdownTheme: () => ({ ...getMarkdownTheme(), codeBlockIndent: this.settings.getCodeBlockIndent() }),
      outputPad: () => this.settings.getOutputPad(),
      transformers: () => this.renderers.markdownTransformers,
      diagrams: this.diagrams,
      images: this.images,
      tools: () => ({ showImages: this.settings.getShowImages(), imageWidthCells: this.settings.getImageWidthCells(), outputPad: this.settings.getOutputPad() }),
      openLink: (item, href) => {
        // another of harness's documents shows here too; any other link opens on this machine
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          this.openUrl(href);
        } else {
          void this.workbench.openDocumentLink(item, href);
        }
      },
      sight: (model, sight) => this.workbench.see(model, sight),
      ...(this.workbench.files !== undefined
        ? {
            files: {
              actions: () => this.workbench.fileActions(),
              drift: (card) => this.workbench.fileDrift(card),
              act: (card, action) => this.workbench.fileAction(card, action),
            },
          }
        : {}),
    };
  }

  /** The ways back this window listens for, once each listens: the port it listens on by its way back's (for tests and drivers). */
  callbackPorts(): Promise<Map<number, number>> {
    return this.callbackListener.ready();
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
      // a press or a repeat (a click too): the operator works in this window now
      this.workbench.operatorActs();
    }
    const mode = modeOf({
      input: this.screen?.input ?? "editor",
      panel: this.overlayHandles.has("panel"),
      naming: this.screen?.naming !== undefined,
      // the session's terminal shown, or a task's taken over: every key is its program's but its exit
      terminal: (this.terminalOverlay !== undefined && this.terminalOverlay.view.terminal.program.kind === "shell") || this.workbench.taskCaptured,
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
    this.workbench.closeSeparatorName(); // an action's key leaves the separator's name as it was
    if (action === "app.quit") {
      this.onQuit();
    } else if (action === "editor.submit") {
      // the app submits: pi-tui's editor would take Alt+Enter for a new line
      const text = this.editor.getText();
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
      this.transcriptTop();
    } else if (action === "transcript.bottom") {
      this.transcriptScroll.scrollToEnd();
      this.tui.requestRender();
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
        await this.workbench.chooseHub(row.hub.name);
        break;
      case "add":
        this.workbench.pairHub();
        break;
      case "tab":
        await this.workbench.gotoTab(row.tab.index);
        await this.loadCompletions().catch(() => undefined);
        break;
      case "new":
        await this.workbench.act("tabs.new");
        break;
      case "separator":
        break; // a separator opens nothing (the strip never offers it)
      case "item": {
        const tab = this.workbench.activeTab();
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
