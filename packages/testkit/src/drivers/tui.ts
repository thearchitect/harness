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
import type { TranscriptCache } from "#client/model/transcript-source.ts";
import type { Screen, Workbench } from "#client/workbench/workbench.ts";
import type { ViewStateStore } from "#client/workbench/view-state.ts";
import { memoryClientStore, type ClientStore } from "#client/settings/client-settings.ts";
import type { App } from "#tui/app.ts";
import { LOCAL_HUB, startWindow, type WindowStart } from "#cli/window.ts";
import type { Remote } from "#cli/remotes.ts";
import { gridHtml, screenshot } from "../capture/rasterize.ts";
import { until, UNTIL_GUARD_MS } from "../wait.ts";
import { VirtualTerminal } from "./terminal.ts";
import type { KittyPlacement } from "./kitty-graphics.ts";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";

export type TuiDriverOptions = {
  columns?: number;
  rows?: number;
  cwd: string;
  /** Where the window keeps its state: given, it is restored at the start (a TUI started again). */
  viewStore?: ViewStateStore;
  /** Where the window keeps its own files (settings, view, hubs); a store in memory by default. */
  store?: ClientStore;
  /** Other machines' hubs, outside the window: how each is reached (none by default). */
  remotes?: Remote[];
  connectRemote?: (remote: Remote) => Promise<HubConnection>;
  /** What the window starts with, as `harness` was called (by default the window as it was left, then a new session in `cwd`). */
  start?: WindowStart;
  /** Where the window keeps its copies of transcripts (none by default: read from the hub each time). */
  transcriptCache?: TranscriptCache;
  /** The terminal shows images by the kitty graphics protocol (none by default, as a terminal pi-tui does not know). */
  graphics?: "kitty";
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

  private constructor(terminal: VirtualTerminal, client: ClientModel, workbench: Workbench, app: App, log: ClientLog, outside: { opened: string[]; copied: string[] }) {
    this.log = log;
    this.terminal = terminal;
    this.client = client;
    this.workbench = workbench;
    this.app = app;
    this.opened = outside.opened;
    this.copied = outside.copied;
  }

  /** A TUI on `connection` (the client's home hub), started on a new session in `cwd`. */
  static async start(open: () => Promise<HubConnection>, options: TuiDriverOptions): Promise<TuiDriver> {
    const terminal = new VirtualTerminal(options.columns ?? 140, options.rows ?? 40);
    if (options.graphics === "kitty") {
      // what pi-tui would find in kitty's environment: the window draws its images by the protocol
      setCapabilities({ ...getCapabilities(), images: "kitty" });
    } else {
      // the capabilities pi-tui finds in this process's environment
    }
    const outside = { opened: [] as string[], copied: [] as string[] };
    const window = await startWindow({
      // the window's own home holds nothing here: the stand's hub keeps everything
      home: mkdtempSync(join(tmpdir(), "tw-")),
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
      ...(options.transcriptCache !== undefined ? { transcriptCache: options.transcriptCache } : {}),
      ownLog: false,
      onQuit: () => undefined,
      onProblem: (message) => {
        throw new Error(message);
      },
      terminal,
      openUrl: (url) => outside.opened.push(url),
      copyText: async (text) => {
        outside.copied.push(text);
      },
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

  /** Resolves when `predicate` holds for the screen text of an idle window; `guardMs` only guards against hanging. */
  async waitForText(predicate: (text: string) => boolean, guardMs = UNTIL_GUARD_MS): Promise<string> {
    let text = "";
    await until(
      async () => {
        await this.settle();
        text = this.text();
        return predicate(text);
      },
      `the screen to match; it shows:\n${this.text()}`,
      guardMs,
    ).catch((error: unknown) => {
      throw new Error(`the screen never matched; it shows:\n${this.text()}`, { cause: error });
    });
    return text;
  }

  /** The window is idle (it waits on nothing of its own, its last frame drawn: idle.ts) and that frame is on the virtual terminal. */
  async settle(): Promise<void> {
    let idle = false;
    void this.app.whenIdle().then(() => (idle = true));
    await until(() => idle, "the window idle").catch((error: unknown) => {
      throw new Error(`the window never got idle: it waits on ${this.app.waitingNow().join(", ") || "nothing now"}`, { cause: error });
    });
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
    this.app.stop();
    this.client.dispose();
  }
}
