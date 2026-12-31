// The TUI driver: the window `harness` puts together (cli/window.ts: the same client, hub names,
// log, workbench, start and app) on a virtual terminal, connected to a stand's hub. Tests act by keymap action ids (the same ids the app driver uses), type text, press raw
// keys, and read what the screen shows: the Workbench's screen (the verdict), the terminal's text,
// and captures (text, ANSI, PNG) for reports.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubConnection } from "#client/connection.ts";
import type { ActionId } from "#client/input/actions.ts";
import type { ClientModel } from "#client/model/client-model.ts";
import type { ClientLog } from "#client/model/client-log.ts";
import type { Screen, Workbench } from "#client/workbench/workbench.ts";
import type { ViewStateStore } from "#client/workbench/view-state.ts";
import { memoryClientStore, type ClientStore } from "#client/settings/client-settings.ts";
import type { OpenedStore } from "#client/store/store.ts";
import type { App } from "#tui/app.ts";
import { LOCAL_HUB, startWindow, type WindowStart } from "#cli/window.ts";
import type { Remote } from "#cli/remotes.ts";
import { gridHtml, screenshot } from "../capture/rasterize.ts";
import { until } from "../wait.ts";
import { watchdog } from "../watchdog.ts";
import { VirtualTerminal, type PlaceholderImage } from "./terminal.ts";
import type { KittyPlacement } from "./kitty-graphics.ts";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { setPlaceholders } from "#tui/kitty-placeholders.ts";

export type TuiDriverOptions = {
  columns?: number;
  rows?: number;
  cwd: string;
  /** Where the window keeps its state: given, it is restored at the start (a TUI started again). */
  viewStore?: ViewStateStore;
  /** The client's store of its hubs' journals (a TUI's sessions.db on its thread, openTuiStore); in memory by default. */
  sessions?: OpenedStore;
  /** Where the window keeps its own files (settings, view, hubs); a store in memory by default. */
  store?: ClientStore;
  /** Other machines' hubs, outside the window: how each is reached (none by default). */
  remotes?: Remote[];
  connectRemote?: (remote: Remote) => Promise<HubConnection>;
  /** What the window starts with, as `harness` was called (by default the window as it was left, then a new session in `cwd`). */
  start?: WindowStart;
  /** The terminal shows images by the kitty graphics protocol (none by default, as a terminal pi-tui does not know). */
  graphics?: "kitty";
  /** The window's own home (its copies of files, its images' cache): another window's, a window started again on its machine; a new one by default. */
  home?: string;
  /**
   * Where a sign-in's way back listens (the TUI's callbackPort): any free port by default — the
   * stand's "other machine" is this one, its sign-in listens on the port itself; `same`: the port,
   * as on a machine of its own (busy here, then).
   */
  callbackPort?: "any" | "same";
};

export class TuiDriver {
  /** What the window logged goes to its hub now. */
  async flushLog(): Promise<void> {
    await this.log.flush();
  }

  private readonly log: ClientLog;
  readonly terminal: VirtualTerminal;
  readonly client: ClientModel;
  readonly workbench: Workbench;
  readonly app: App;
  /** Links the TUI opened in the browser, text it copied: recorded, never sent to this machine's. */
  readonly opened: string[];
  readonly copied: string[];
  /** What a file's actions did on "this machine": the file opened, its folder, the file on the clipboard (recorded, never done). */
  readonly files: { effect: "open" | "reveal" | "copyFile"; path: string }[];
  /** The window's own home (its client/files), and where `save` puts a file: `<home>/Downloads`. */
  readonly home: string;
  /** Its part in the watchdog: what it draws, what it waits on. */
  private readonly letGo: () => void;
  /** What the window told the operator (its `status` records), in order: a notice leaves the screen after a while, its record stays. */
  private readonly statuses: string[] = [];
  private readonly unobserve: () => void;

  private constructor(
    terminal: VirtualTerminal,
    client: ClientModel,
    workbench: Workbench,
    app: App,
    log: ClientLog,
    outside: { opened: string[]; copied: string[]; files: { effect: "open" | "reveal" | "copyFile"; path: string }[]; home: string },
  ) {
    this.log = log;
    this.files = outside.files;
    this.home = outside.home;
    this.terminal = terminal;
    this.client = client;
    this.workbench = workbench;
    this.app = app;
    this.opened = outside.opened;
    this.copied = outside.copied;
    this.unobserve = log.observe((record) => {
      if (record.event === "status") {
        this.statuses.push(String(record.message));
      } else {
        // not a notice
      }
    });
    // its screen for the report; its progress is its stand's logs (a frame is none: a clock redraws a
    // window that waits for nothing; what its hub sends on a clock, a reading ahead, neither)
    this.letGo = watchdog.watch({
      name: "a TUI window",
      progress: () => 0,
      describe: () => `it waits on: ${app.waitingNow().join(", ") || "nothing"}\n${terminal.text().join("\n")}`,
    });
  }

  /** A TUI on `connection` (the client's home hub), started on a new session in `cwd`. */
  static async start(open: () => Promise<HubConnection>, options: TuiDriverOptions): Promise<TuiDriver> {
    const terminal = new VirtualTerminal(options.columns ?? 140, options.rows ?? 40);
    if (options.graphics === "kitty") {
      // what pi-tui and the transcript would find in kitty's environment: images by the protocol, as placeholders
      setCapabilities({ ...getCapabilities(), images: "kitty" });
      setPlaceholders(true);
    } else {
      // the capabilities pi-tui finds in this process's environment; no placeholders
      setPlaceholders(false);
    }
    // the window's own home holds nothing here but its copies of files: the stand's hub keeps everything
    const home = options.home ?? mkdtempSync(join(tmpdir(), "tw-"));
    const outside = { opened: [] as string[], copied: [] as string[], files: [] as { effect: "open" | "reveal" | "copyFile"; path: string }[], home };
    const record =
      (effect: "open" | "reveal" | "copyFile") =>
      async (path: string): Promise<void> => {
        outside.files.push({ effect, path });
      };
    const window = await startWindow({
      home,
      cwd: options.cwd,
      version: "test",
      connectLocal: open,
      remotes: options.remotes ?? [],
      connectRemote: options.connectRemote ?? (() => Promise.reject(new Error("a test window has no remote hubs"))),
      start: options.start ?? { kind: "as-left" },
      // a fresh client's settings: its default theme, dark
      store: options.store ?? memoryClientStore(),
      extensions: [],
      holdsHome: () => false,
      ...(options.viewStore !== undefined ? { viewStore: options.viewStore } : {}),
      ...(options.sessions !== undefined ? { sessions: options.sessions } : {}),
      ownLog: false,
      onQuit: () => undefined,
      onProblem: (message) => {
        throw new Error(message);
      },
      terminal,
      openUrl: (url) => outside.opened.push(url),
      // the stand's "other machine" is this one: its sign-in listens on the port, the window on any free one
      callbackPort: options.callbackPort === "same" ? (port) => port : () => 0,
      copyText: async (text) => {
        outside.copied.push(text);
      },
      files: { open: record("open"), reveal: record("reveal"), copyFile: record("copyFile") },
      downloads: join(home, "Downloads"),
    });
    // a window without tabs chooses a new session's folder; a test starts on a new session in `cwd`, as `harness <dir>`
    if (window.workbench.tabs().length === 0) {
      await window.workbench.newTab(LOCAL_HUB, options.cwd);
    } else {
      // the window's tabs, from the hub's workspace
    }
    await terminal.flushed();
    return new TuiDriver(terminal, window.client, window.workbench, window.app, window.log, outside);
  }

  async act(action: ActionId): Promise<void> {
    await this.app.act(action);
    await this.settle();
  }

  /** Text into whatever has focus (the editor, a dialog, a list), as typed. */
  async type(text: string): Promise<void> {
    for (const char of text) {
      this.terminal.send(char);
    }
    await this.settle();
  }

  /** Raw key bytes (e.g. "\r", "\x1b[B"). */
  async press(data: string): Promise<void> {
    this.terminal.send(data);
    await this.settle();
  }

  /** Sends the editor's text (Ctrl+Enter as a kitty-less terminal reports Alt+Enter). */
  async submit(): Promise<void> {
    await this.press("\x1b\r");
  }

  screen(): Screen {
    return this.workbench.screen(this.terminal.columns, { mode: "plan" });
  }

  text(): string {
    return this.terminal.text().join("\n");
  }

  /** The kitty images placed on the screen now (rows from its top), once the last frame is on it. */
  images(): KittyPlacement[] {
    return this.terminal.images();
  }

  /** The images placeholder cells show on the screen now (rows from its top). */
  placeholders(): PlaceholderImage[] {
    return this.terminal.placeholders();
  }

  /** Resolves when `predicate` holds for the screen text of an idle window (the watchdog's report shows the screen of a hang). */
  async waitForText(predicate: (text: string) => boolean): Promise<string> {
    let text = "";
    await until(async () => {
      await this.settle();
      text = this.text();
      return predicate(text);
    }, "the TUI's screen to match");
    return text;
  }

  /** Resolves with the first notice the window told (its status line) that matches, since the window started. */
  async told(match: string | RegExp): Promise<string> {
    const found = (): string | undefined => this.statuses.find((message) => (typeof match === "string" ? message.includes(match) : match.test(message)));
    await until(() => found() !== undefined, `the window to tell: ${String(match)}`);
    return found() ?? "";
  }

  /** The window is idle (it waits on nothing of its own, its last frame drawn: idle.ts) and that frame is on the virtual terminal. */
  async settle(): Promise<void> {
    let idle = false;
    void this.app.whenIdle().then(() => (idle = true));
    await until(() => idle, "the TUI window idle");
    await this.terminal.flushed();
  }

  /** screen.txt, screen.ansi and, with a browser, screen.png into `dir`. */
  async capture(dir: string, name = "screen"): Promise<string[]> {
    await this.settle();
    const files = [join(dir, `${name}.txt`), join(dir, `${name}.ansi`)];
    writeFileSync(files[0] ?? "", `${this.text()}\n`);
    writeFileSync(files[1] ?? "", this.terminal.ansi);
    try {
      const png = join(dir, `${name}.png`);
      writeFileSync(png, await screenshot(gridHtml(this.terminal.cells())));
      files.push(png);
    } catch {
      // no browser here: text and ANSI only
    }
    return files;
  }

  stop(): void {
    this.unobserve();
    this.letGo();
    this.app.stop();
    this.client.dispose();
  }
}
