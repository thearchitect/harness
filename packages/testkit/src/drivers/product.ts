// The product as the operator runs it: the real `harness` of a bundle (or the checkout's) in a
// pseudo-terminal on a stand's home, its hub held by that window as on any machine, and the real
// web app that hub serves, paired by a one-time link like any browser. Nothing of the window is put
// together by the test: keys go in as a terminal sends them (legacy bytes, or the kitty protocol
// when the driver answers pi-tui's query for it), the screen comes back through the terminal core's
// (terminal/src/screen.ts), frame by frame.

import { execFile } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { HubConnection } from "#client/connection.ts";
import { GLOBAL_ACTIONS, globalKeys, type GlobalActionId } from "#client/input/actions.ts";
import { unixTransport } from "#hub/endpoints/transports.ts";
import { socketPath } from "#hub/endpoints/unix.ts";
import { encodeKey, keyFromId, type KeyModes } from "#terminal/keys.ts";
import { encodeMouse } from "#terminal/mouse.ts";
import { spawnPty, type PtyProcess } from "#terminal/pty.ts";
import { Screen, type Cell, type XTerm } from "#terminal/screen.ts";
import type { StandHome } from "../stand/stand.ts";
import { WebDriver, type WebDriverOptions } from "./web.ts";
import { IDLE_MARKS_ENV } from "#tui/idle.ts";
import { MEMORY_PROBE_ENV } from "#tui/memory-probe.ts";
import { until } from "../wait.ts";
import { watched, watchdog } from "../watchdog.ts";

const run = promisify(execFile);

export type ProductOptions = {
  /** The bundle's directory (HARNESS_BUNDLE); its bin/harness runs. */
  bundle: string;
  home: StandHome;
  /** `harness`'s arguments: a new session in the stand's project by default (`harness <dir>`). */
  args?: string[];
  columns?: number;
  rows?: number;
  /** The terminal speaks the kitty keyboard protocol (Ghostty, kitty, WezTerm); legacy bytes otherwise (tmux, Terminal.app). */
  kitty?: boolean;
  /** The session terminal's shell: /bin/sh by default. */
  shell?: string;
  /** The account its hub tells, `<user>@<host>`: alice@harness by default; another machine's window names its own. */
  account?: string;
  /** The window answers `memory()` (tui/memory-probe.ts): node's collector exposed to it and its hub, the probe on. */
  memoryProbe?: boolean;
  /** The terminal shows images by the kitty graphics protocol (kitty's environment, its answer to the cell size): none by default, the outer terminal's never taken. */
  kittyGraphics?: boolean;
  /** Every frame the window draws kept as the screen's text once it is on it (`frames()`). */
  frames?: boolean;
  /** More of the window's environment: what a machine reached over ssh needs (sshMachine). */
  env?: Record<string, string>;
};

/** Where the product's agents look: the stand's scripted model, no user configuration (also a window a test's task runs: tty-task). */
export function productEnv(options: ProductOptions): Record<string, string> {
  // the bundle serves its own web build: an outer harness's (these tests run inside one) would win over it in its launcher
  // and the terminal is the driver's: what names the outer one (kitty, Ghostty) is not inherited
  const outer = new Set(["HARNESS_APP_WEB", "KITTY_WINDOW_ID", "TERM_PROGRAM", "GHOSTTY_RESOURCES_DIR"]);
  const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !outer.has(entry[0])));
  // the session's terminal runs a plain shell, not the user's (fish greetings, prompts and syntax are theirs);
  // the update is not asked for: the answer depends on the network and the day
  return {
    ...inherited,
    ...options.home.env,
    HARNESS_HOME: options.home.dataDir,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    SHELL: options.shell ?? "/bin/sh",
    HARNESS_UPDATE_CHECK: "off",
    HARNESS_ACCOUNT: options.account ?? "alice@harness",
    // the window marks when it is idle (tui/idle.ts): the driver waits for that, never for time
    [IDLE_MARKS_ENV]: "1",
    // kitty's environment: images by its protocol, as placeholders (tui/kitty-placeholders.ts)
    ...(options.kittyGraphics === true ? { KITTY_WINDOW_ID: "1" } : {}),
    ...(options.memoryProbe === true ? { NODE_OPTIONS: [inherited.NODE_OPTIONS, "--expose-gc"].filter((option) => option !== undefined && option !== "").join(" "), [MEMORY_PROBE_ENV]: "1" } : {}),
    ...options.env,
  };
}

/** The window's marks (tui/idle.ts, tui/memory-probe.ts): idle (the input bytes it read; its size), busy (what it waits on), memory (its heaps in use, its hub's, its resident set). */
const MARK = /\x1b_harness-(idle|busy|memory);([^\x1b]*)\x1b\\/g;

/** The end of a frame: pi-tui draws each in synchronized output. */
const FRAME_END = "\x1b[?2026l";

/** What a terminal of 9×18-pixel cells answers to the question of its cell size (CSI 16 t). */
const CELL_SIZE_QUERY = "\x1b[16t";
const CELL_SIZE_ANSWER = "\x1b[6;18;9t";

/**
 * What a window and the hub it holds keep in use (bytes): the heaps after a collection — the
 * window's thread (`window`), each of its own threads by name (`threads`: `store`, `diagrams` once
 * it runs), the hub's thread — and the process's resident set (`rss`, the hub's thread in it).
 */
export type MemoryUse = { window: number; hub: number; rss: number; threads: Record<string, number> };

export class ProductTui {
  readonly options: ProductOptions;
  readonly term: XTerm;
  private readonly screen: Screen;
  private readonly pty: PtyProcess;
  /** Resolves with the process's exit code. */
  readonly exited: Promise<number>;
  /** Whether the process has ended (a stop then has nothing to signal). */
  private ended = false;
  private pending: Promise<void> = Promise.resolve();
  /** Everything the window wrote, for reports. */
  ansi = "";
  /** Bytes written to the window's input so far (keys, the terminal's own answers). */
  private written = 0;
  /** The window's last idle mark, once the terminal shows what came before it. */
  private idle: { bytes: number; columns: number; rows: number } | undefined;
  /** Its last busy mark: what it waits on, after what it had read, at its size; undefined once idle. */
  private waiting: { bytes: number; columns: number; rows: number; on: string[] } | undefined;
  /** What the window last said it waits on (its busy mark), for a wait that fails. */
  private busy = "";
  /** The start of a mark cut by the end of a write, read with the next. */
  private markCut = "";
  /** The memory marks read so far: the last one, and how many. */
  private measured: { count: number; last: { window: number; hub: number | undefined; rss: number; threads: Record<string, number> } | undefined } = { count: 0, last: undefined };
  /** The frames drawn so far, each the screen's text once on it (`frames`). */
  private readonly drawn: string[] = [];
  /** The start of a frame's end cut by the end of a write, found with the next. */
  private frameCut = "";

  private constructor(options: ProductOptions) {
    this.options = options;
    const columns = options.columns ?? 140;
    const rows = options.rows ?? 40;
    this.screen = new Screen({ cols: columns, rows, scrollback: 0 });
    this.term = this.screen.term;
    const screen = this.screen;
    // the screen written frame by frame (shown), a new size taken at once (the window's idle mark names it)
    const target = { screen, output: (data: string) => this.shown(data), resize: (cols: number, rows: number) => screen.resize(cols, rows) };
    this.pty = spawnPty(target, {
      file: join(options.bundle, "bin/harness"),
      args: options.args ?? [options.home.project],
      cwd: options.home.project,
      env: productEnv(options),
      cols: columns,
      rows,
      // the terminal's own answers (device attributes, cursor reports) go back as a terminal's would: counted as what the window read
      reply: (data) => this.input(data),
    });
    // its part in the watchdog while it runs: its screen for the report; its progress is its stand's logs
    // (a frame is none: a clock redraws a window that waits for nothing); a hang ends it as a system
    // does, so it never outlives the test's process (its agents with it)
    const letGo = watchdog.watch({
      name: "the product's window",
      progress: () => 0,
      describe: () => `it last waited on: ${this.busy || "nothing"}\n${this.text()}`,
      onHang: () => {
        if (!this.ended) {
          this.pty.signal("SIGTERM");
        } else {
          // ended already
        }
      },
    });
    this.exited = new Promise((resolve) =>
      this.pty.onExit((exitCode) => {
        this.ended = true;
        letGo();
        resolve(exitCode);
      }),
    );
  }

  /** What the window wrote: on the screen in order, each frame kept once on it, the answers it asks of its terminal given. */
  private shown(data: string): void {
    const options = this.options;
    {
      this.ansi += data;
      // pi-tui asks for the kitty protocol: a kitty terminal says which flags it took
      if (options.kitty === true && data.includes("\x1b[?u")) {
        this.input("\x1b[?7u");
      } else {
        // a legacy terminal does not answer: pi-tui reads legacy bytes
      }
      // pi-tui asks for the cell's size in pixels where images are shown: kitty answers it
      if (options.kittyGraphics === true && data.includes(CELL_SIZE_QUERY)) {
        this.input(CELL_SIZE_ANSWER);
      } else {
        // no images, or not asked
      }
      // each frame kept once the terminal shows it; a mark counts once the terminal shows what came before it
      for (const part of options.frames === true ? this.framesOf(data) : [{ data, frame: false }]) {
        this.pending = this.pending.then(() => new Promise<void>((resolve) => this.screen.write(part.data, resolve))).then(() => {
            if (part.frame) {
              this.drawn.push(this.text());
            } else {
              // a part that ends no frame
            }
          });
      }
      this.pending = this.pending.then(() => this.readMarks(data));
    }
  }

  /** `harness` in the pseudo-terminal, once its window shows (its strip's hub block). */
  static async start(options: ProductOptions): Promise<ProductTui> {
    const tui = new ProductTui(options);
    await tui.waitForText((text) => text.includes("+ add"));
    return tui;
  }

  /** A write cut after each frame's end (one cut by the write's end found with the next): each part, and whether a frame ends with it. */
  private framesOf(data: string): { data: string; frame: boolean }[] {
    const text = this.frameCut + data;
    const parts: { data: string; frame: boolean }[] = [];
    let from = 0;
    for (let at = text.indexOf(FRAME_END); at !== -1; at = text.indexOf(FRAME_END, at + FRAME_END.length)) {
      // the end's last byte is in this write: what the cut held was written with the write before
      const end = at + FRAME_END.length - this.frameCut.length;
      parts.push({ data: data.slice(from, end), frame: true });
      from = end;
    }
    if (from < data.length) {
      parts.push({ data: data.slice(from), frame: false });
    } else {
      // the write ends with a frame
    }
    // a frame's end begun at the end of this write: found with the next
    const tail = text.slice(Math.max(0, text.length - FRAME_END.length + 1));
    const begun = Array.from({ length: tail.length }, (_, index) => tail.slice(index)).find((rest) => FRAME_END.startsWith(rest));
    this.frameCut = begun ?? "";
    return parts;
  }

  /** Every frame the window drew so far, each the screen's text once on it (`frames`). */
  frames(): readonly string[] {
    if (this.options.frames !== true) {
      throw new Error("the window was started without frames");
    } else {
      return this.drawn;
    }
  }

  /** The window's process (its log's records carry it). */
  get pid(): number {
    return this.pty.pid;
  }

  /** Everything the window reads goes through here: its count is what an idle mark answers. */
  private input(data: string): void {
    this.written += Buffer.byteLength(data, "utf8");
    this.pty.write(data);
  }

  private readMarks(data: string): void {
    const text = this.markCut + data;
    for (const match of text.matchAll(MARK)) {
      if (match[1] === "idle") {
        const [bytes, size] = (match[2] ?? "").split(";");
        const [columns, rows] = (size ?? "").split("x");
        this.idle = { bytes: Number(bytes), columns: Number(columns), rows: Number(rows) };
        this.waiting = undefined;
      } else if (match[1] === "memory") {
        const [window, hub, rss, threads] = (match[2] ?? "").split(";");
        const named = (threads ?? "")
          .split(",")
          .filter((thread) => thread !== "")
          .map((thread) => thread.split("="));
        this.measured = {
          count: this.measured.count + 1,
          last: { window: Number(window), hub: hub !== undefined && hub !== "" ? Number(hub) : undefined, rss: Number(rss), threads: Object.fromEntries(named.map(([name, heap]) => [name ?? "", Number(heap)])) },
        };
      } else {
        const [bytes, size, what] = (match[2] ?? "").split(";");
        const [columns, rows] = (size ?? "").split("x");
        this.busy = what ?? "";
        this.waiting = { bytes: Number(bytes), columns: Number(columns), rows: Number(rows), on: (what ?? "").split(",") };
      }
    }
    // a mark's start at the end of this write: read with the next
    const start = text.lastIndexOf("\x1b_harness-");
    const open = start !== -1 && text.indexOf("\x1b\\", start) === -1;
    const escape = text.lastIndexOf("\x1b");
    this.markCut = open ? text.slice(start) : escape !== -1 && escape >= text.length - "\x1b_harness-".length && "\x1b_harness-".startsWith(text.slice(escape)) ? text.slice(escape) : "";
  }

  private get modes(): KeyModes {
    return { applicationCursor: false, kitty: this.options.kitty === true };
  }

  /** A click of the left button on a cell (zero-based), as the terminal reports it: its press, then its release. */
  async click(column: number, row: number): Promise<void> {
    const click = encodeMouse({ kind: "click", col: column + 1, row: row + 1 }, this.screen.mouseModes);
    if ("refused" in click) {
      throw new Error(`a click at ${column},${row}: ${click.refused}`);
    } else {
      this.input(click.bytes);
      await this.settle();
    }
  }

  /** Text as typed. */
  async type(text: string): Promise<void> {
    this.input(text);
    await this.settle();
  }

  /** A key by pi-tui's name (`ctrl+n`, `alt+/`, `escape`, `pageDown`), as this terminal sends it (`besides`: settleWaitingOn). */
  async key(id: string, besides?: readonly string[]): Promise<void> {
    const bytes = id === "escape" && this.options.kitty === true ? "\x1b[27u" : encodeKey(keyFromId(id), this.modes);
    if (bytes === undefined) {
      throw new Error(`a terminal sends nothing for ${id}`);
    } else if (besides !== undefined) {
      this.input(bytes);
      await this.settleWaitingOn(besides);
    } else {
      this.input(bytes);
      await this.settle();
    }
  }

  /** A global action by its first key (Ctrl+letter), as the operator presses it (`besides`: settleWaitingOn). */
  async act(action: GlobalActionId, besides?: readonly string[]): Promise<void> {
    const key = globalKeys(GLOBAL_ACTIONS[action].key)[0];
    if (key === undefined) {
      throw new Error(`no key for ${action}`);
    } else {
      await this.key(key, besides);
    }
  }

  /** Sends the message: Ctrl+Enter where the terminal tells it apart (kitty), Alt+Enter where it cannot. */
  async submit(): Promise<void> {
    await this.key(this.options.kitty === true ? "ctrl+enter" : "alt+enter");
  }

  /** This window's hub (its socket in the home), for looking at what the window did. */
  async hub(): Promise<HubConnection> {
    return await HubConnection.open(await unixTransport(socketPath(this.options.home.dataDir)), { client: "test", machine: "alice@harness" });
  }

  /**
   * The window took everything written to it and answered it: its idle mark (tui/idle.ts) counts
   * every byte and its size is the terminal's, and the terminal shows the frame before that mark.
   */
  async settle(): Promise<void> {
    await until(
      () => this.idle !== undefined && this.idle.bytes >= this.written && this.idle.columns === this.term.cols && this.idle.rows === this.term.rows,
      `the window idle after ${this.written} bytes at ${this.term.cols}x${this.term.rows} (its last idle mark: ${JSON.stringify(this.idle)}; it last waited on: ${this.busy})`,
    );
    await this.pending;
  }

  /**
   * The same, for a window that waits on what the test holds back itself (`besides`: the requests a
   * way to its hub withholds, sshMachine, and what waits on them — each a wait's name or its start,
   * `starting remote/`): idle, or its last busy mark, after every byte at the terminal's size, waits
   * on nothing else — its frame drawn.
   */
  async settleWaitingOn(besides: readonly string[]): Promise<void> {
    await until(() => {
      const idle = this.idle !== undefined && this.idle.bytes >= this.written && this.idle.columns === this.term.cols && this.idle.rows === this.term.rows;
      const waiting = this.waiting;
      const held = waiting !== undefined && waiting.bytes >= this.written && waiting.columns === this.term.cols && waiting.rows === this.term.rows && waiting.on.every((what) => besides.some((allowed) => what.startsWith(allowed)));
      return idle || held;
    }, `the window waiting on ${besides.join(", ")} alone after ${this.written} bytes at ${this.term.cols}x${this.term.rows} (it last waited on: ${this.busy})`);
    await this.pending;
  }

  text(): string {
    return this.screen.text().join("\n");
  }

  /**
   * What the window and the hub it holds keep in use, each after a collection (`memoryProbe`): asked
   * by SIGUSR2, answered by the window's memory mark.
   */
  async memory(): Promise<MemoryUse> {
    if (this.options.memoryProbe !== true) {
      throw new Error("the window was started without memoryProbe");
    } else {
      const before = this.measured.count;
      process.kill(this.pty.pid, "SIGUSR2");
      await until(() => this.measured.count > before, "the window's memory mark after SIGUSR2");
      const last = this.measured.last;
      if (last === undefined || last.hub === undefined) {
        throw new Error(`the window holds no hub to measure (its mark: ${JSON.stringify(last)})`);
      } else {
        return { window: last.window, hub: last.hub, rss: last.rss, threads: last.threads };
      }
    }
  }

  /** The terminal takes another size, as a window resized does (`besides`: what the window may wait on still, settleWaitingOn). */
  async resize(columns: number, rows: number, besides?: readonly string[]): Promise<void> {
    this.pty.resize(columns, rows);
    if (besides !== undefined) {
      await this.settleWaitingOn(besides);
    } else {
      await this.settle();
    }
  }

  cells(): Cell[][] {
    return this.screen.cells();
  }

  /** Resolves when the screen's text matches. */
  async waitForText(predicate: (text: string) => boolean): Promise<string> {
    let text = "";
    await until(async () => {
      await this.pending;
      text = this.text();
      return predicate(text);
    }, "the product's screen to match");
    return text;
  }

  /** Resolves when the screen's cells (text and style) match. */
  async waitForCells(predicate: (cells: Cell[][]) => boolean): Promise<void> {
    await until(async () => {
      await this.pending;
      return predicate(this.cells());
    }, "the product's cells to match");
  }

  /** Runs `harness <args>` of the same bundle on the same home (the hub's admin commands). */
  async command(args: string[]): Promise<string> {
    const { stdout } = await run(join(this.options.bundle, "bin/harness"), args, { env: productEnv(this.options), cwd: this.options.home.project });
    return stdout;
  }

  /** The web app this window's hub serves, on a free loopback port, paired by a one-time link. */
  async web(options: WebDriverOptions = {}): Promise<WebDriver> {
    return await WebDriver.open((await this.pairingLink("browser")).link, options);
  }

  /**
   * A one-time pairing link of this window's hub for a device of this name (`<url>/#pair=<code>`),
   * its network access on (a free loopback port) the first time.
   */
  async pairingLink(name: string): Promise<{ link: string; url: string; code: string }> {
    if (this.served === undefined) {
      const port = await freePort();
      await this.command(["hub", "network", "on", "--listen", `127.0.0.1:${port}`, "--url", `http://127.0.0.1:${port}`]);
      this.served = `http://127.0.0.1:${port}`;
    } else {
      // on already
    }
    const added = await this.command(["hub", "device", "add", "--name", name]);
    const link = /https?:\/\/\S+#pair=\S+/.exec(added)?.[0];
    const code = link !== undefined ? new URLSearchParams(new URL(link).hash.slice(1)).get("pair") : null;
    if (link === undefined || code === null) {
      throw new Error(`no pairing link in:\n${added}`);
    } else {
      return { link, url: this.served, code };
    }
  }

  /** Where this window's hub serves, once its network access is on. */
  private served: string | undefined;

  /** Quits as the operator does (Ctrl+Q; confirmed when asked), and waits for the process. */
  async quit(): Promise<number> {
    // the key is sent without settling: quitting ends the window, which marks nothing more
    const key = globalKeys(GLOBAL_ACTIONS["app.quit"].key)[0];
    const bytes = key !== undefined ? encodeKey(keyFromId(key), this.modes) : undefined;
    if (bytes === undefined) {
      throw new Error("no key for app.quit");
    } else {
      this.input(bytes);
    }
    // it ends, or asks first (agents work, other windows use its hub)
    await until(() => this.ended || this.text().includes("Quitting stops"), "the window ends or asks before it quits");
    if (this.ended) {
      return await this.exited;
    } else {
      this.input("\r"); // Enter confirms
      return await watched(this.exited, "the window's process to end after its quit");
    }
  }

  /**
   * Stops the window as a system does (SIGTERM: it quits, its hub stopping the agents) and waits for
   * its process: nothing of it writes into its home after.
   */
  async stop(): Promise<void> {
    if (!this.ended) {
      this.pty.signal("SIGTERM");
    } else {
      // quit already
    }
    await watched(this.exited, "the window's process to end after SIGTERM");
  }
}

/**
 * Another machine, for the screens of a remote hub: a window of the bundle on a home of its own
 * under another account (its hub held by it), its network on a loopback port, and a device of
 * `home` paired with that hub by `harness connect` — kept in that home's remotes as `name`, for a
 * window started there after it. The one way of the screens to another machine's hub.
 */
export async function pairedMachine(options: { bundle: string; home: StandHome; far: StandHome; account: string; name: string; shell?: string }): Promise<ProductTui> {
  const window = await ProductTui.start({ bundle: options.bundle, home: options.far, account: options.account, ...(options.shell !== undefined ? { shell: options.shell } : {}) });
  const { link } = await window.pairingLink(options.name);
  await run(join(options.bundle, "bin/harness"), ["connect", link, "--name", options.name], { env: productEnv({ bundle: options.bundle, home: options.home }), cwd: options.home.project });
  return window;
}

/** The tests' ssh (fakes/withholding-ssh.ts). */
const WITHHOLDING_SSH = fileURLToPath(new URL("../fakes/withholding-ssh.ts", import.meta.url));

/**
 * Another machine's hub this home reaches over ssh (`harness connect ssh://…`, named `name`): an ssh
 * of the tests runs `harness hub attach` on the far home (its hub held by a window there) and never
 * passes on the answers to `withhold`, an operation of the hub — what waits for them stays waiting.
 * Its environment is returned: the windows of this home take it (ProductOptions.env).
 */
export async function sshMachine(options: { bundle: string; home: StandHome; far: StandHome; name: string; withhold: string }): Promise<Record<string, string>> {
  const ssh = join(options.home.root, "withholding-ssh");
  writeFileSync(ssh, `#!/bin/sh\nexec "${process.execPath}" "${WITHHOLDING_SSH}" "$@"\n`);
  chmodSync(ssh, 0o755);
  const env = { HARNESS_SSH: ssh, WITHHOLDING_SSH_HOME: options.far.dataDir, WITHHOLDING_SSH_OP: options.withhold };
  const harness = join(options.bundle, "bin/harness");
  await run(harness, ["connect", `ssh://${options.name}`, "--name", options.name, "--command", harness], { env: productEnv({ bundle: options.bundle, home: options.home, env }), cwd: options.home.project });
  return env;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}
