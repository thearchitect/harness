// A session's terminal as a client shows it (plan polish-3 F), the same for the TUI and the app: its
// own headless xterm gets the hub's screen (terminal_open) and then the stream; the UIs draw its
// visible rows as ANSI lines and put the cursor where it stands. Scrolling the history is this
// client's own. Input and the size go to the hub's shell.

import * as headless from "@xterm/headless";
import { Replica } from "#protocol/replica.ts";
import type { HubOps } from "#protocol/hub.ts";
import type { HubApi } from "./client-model.ts";
import type { KeyModes } from "../terminal-keys.ts";

/**
 * The package is CommonJS marked __esModule: Node's ESM puts it under `default`, Metro's interop
 * gives its exports directly.
 */
const xterm = (headless as { default?: typeof headless }).default ?? headless;

/** History lines a client keeps (the hub keeps as many). */
const SCROLLBACK = 10_000;

type Cell = NonNullable<ReturnType<NonNullable<ReturnType<InstanceType<typeof xterm.Terminal>["buffer"]["active"]["getLine"]>>["getCell"]>>;

/** The SGR of a cell's colors and styles (a full reset first, so each run stands alone). */
function sgr(cell: Cell): string {
  const codes = ["0"];
  if (cell.isBold() !== 0) codes.push("1");
  if (cell.isDim() !== 0) codes.push("2");
  if (cell.isItalic() !== 0) codes.push("3");
  if (cell.isUnderline() !== 0) codes.push("4");
  if (cell.isInverse() !== 0) codes.push("7");
  if (cell.isInvisible() !== 0) codes.push("8");
  if (cell.isStrikethrough() !== 0) codes.push("9");
  const color = (rgb: boolean, palette: boolean, value: number, base: 38 | 48): void => {
    if (rgb) {
      codes.push(`${base};2;${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`);
    } else if (palette) {
      codes.push(`${base};5;${value}`);
    } else {
      // the default color
    }
  };
  color(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor(), 38);
  color(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor(), 48);
  return `\x1b[${codes.join(";")}m`;
}

/**
 * `closed`: not followed (never shown yet, hidden, its hub gone): whoever shows it opens it. `exited`:
 * its program ended, or could not be opened: opened again only as the operator asks (Enter).
 */
export type TerminalState = "closed" | "opening" | "open" | "exited";

/**
 * What runs in it: the session's shell, or its prompt editor on the draft (`prompt:<session>` on the
 * hub; editor_open with the draft as it is when it shows).
 */
export type TerminalProgram = { kind: "shell" } | { kind: "prompt"; draft: () => string };

/** What the hub's terminal tells after its screen, numbered in one stream: its output and its exit. */
type TerminalEvent = { seq: number; kind: "output"; data: string } | { seq: number; kind: "exit"; code: number };

export class TerminalModel {
  readonly hub: string;
  /** The terminal's id on its hub: the session's id, or `prompt:<session id>`. */
  readonly session: string;
  readonly cwd: string;
  readonly program: TerminalProgram;
  private readonly api: () => HubApi;
  private readonly term: InstanceType<typeof xterm.Terminal>;
  private readonly changed: () => void;
  /** Hears why it could not be opened. */
  private readonly failed: (error: unknown) => void;
  state: TerminalState = "closed";
  exitCode: number | undefined;
  /** Lines scrolled up from the bottom (this client's own). */
  private scrolled = 0;
  /** Input typed before the shell runs (shown, not opened yet, or starting): sent, in order, once it runs. */
  private held: string[] = [];
  /** The hub's terminal as this client keeps it: its screen, then exactly the output and exit after it (protocol/replica.ts). */
  private readonly replica: Replica<TerminalEvent, string>;

  constructor(node: string, session: string, cwd: string, api: () => HubApi, changed: () => void, failed: (error: unknown) => void, program: TerminalProgram = { kind: "shell" }) {
    this.hub = node;
    this.session = program.kind === "prompt" ? `prompt:${session}` : session;
    this.cwd = cwd;
    this.program = program;
    this.api = api;
    this.changed = changed;
    this.failed = failed;
    this.term = new xterm.Terminal({ cols: 80, rows: 24, scrollback: SCROLLBACK, allowProposedApi: true });
    this.replica = new Replica<TerminalEvent, string>(
      {
        load: (screen) => {
          this.term.reset();
          this.kittyFlags = [0];
          this.scrolled = 0;
          this.term.write(screen, () => this.changed());
        },
        apply: (event) => {
          switch (event.kind) {
            case "output":
              this.term.write(event.data, () => this.changed());
              break;
            case "exit":
              this.state = "exited";
              this.exitCode = event.code;
              this.changed();
              break;
            default:
              throw new Error(`unknown terminal event: ${JSON.stringify(event satisfies never)}`);
          }
        },
      },
      // something it was sent was lost: its screen is asked for again
      () => {
        this.state = "closed";
        void this.open(this.term.cols, this.term.rows);
      },
    );
    // the kitty keyboard protocol the program pushes (CSI > flags u), sets (CSI = flags u) and pops
    // (CSI < n u); its keys then come whole (terminal-keys.ts)
    const first = (params: (number | number[])[]): number => {
      const value = params[0];
      return typeof value === "number" ? value : (value?.[0] ?? 0);
    };
    this.term.parser.registerCsiHandler({ prefix: ">", final: "u" }, (params) => {
      this.kittyFlags.push(first(params));
      return true;
    });
    this.term.parser.registerCsiHandler({ prefix: "=", final: "u" }, (params) => {
      this.kittyFlags[this.kittyFlags.length - 1] = first(params);
      return true;
    });
    this.term.parser.registerCsiHandler({ prefix: "<", final: "u" }, (params) => {
      this.kittyFlags.splice(-Math.max(1, first(params)));
      return true;
    });
  }

  /** The kitty protocol's flags the program pushed, the current last (the base entry: none). */
  private kittyFlags: number[] = [0];

  /** What the program asked of the keyboard: the cursor keys' mode, the kitty protocol. */
  get keyModes(): KeyModes {
    return { applicationCursor: this.term.modes.applicationCursorKeysMode, kitty: (this.kittyFlags.at(-1) ?? 0) > 0 };
  }

  get cols(): number {
    return this.term.cols;
  }

  get rows(): number {
    return this.term.rows;
  }

  /** Shows it at a size: the hub starts the shell (again after it exited) and sends its screen. A failure is told, once. */
  async open(cols: number, rows: number): Promise<void> {
    if (this.state === "opening" || this.state === "open") {
      return;
    } else {
      this.state = "opening";
      this.exitCode = undefined;
      // what the hub sends from now on waits for the screen, which names the last it includes
      this.replica.reload();
      this.term.resize(Math.max(2, cols), Math.max(1, rows));
      const size = { cwd: this.cwd, cols: this.term.cols, rows: this.term.rows };
      const program = this.program;
      let answer: { screen: string; seq: number };
      try {
        answer =
          program.kind === "prompt"
            ? await this.api().request("editor_open", { session: this.session.slice("prompt:".length), text: program.draft(), ...size })
            : await this.api().request("terminal_open", { session: this.session, ...size });
      } catch (error) {
        if (this.state === "opening") {
          this.state = "exited"; // not opened by being shown again: the failure would repeat with each drawing
          this.failed(error);
          this.changed();
        } else {
          // hidden, or its hub gone, meanwhile
        }
        return;
      }
      const { screen, seq } = answer;
      // open from here on: what was typed meanwhile goes first, in order, then typing goes straight
      this.state = this.state === "opening" ? "open" : this.state;
      const held = this.held;
      this.held = [];
      for (const data of held) {
        this.send(data);
      }
      if (this.replica.loading) {
        this.replica.loaded(screen, seq);
      } else {
        // shown again meanwhile: that answer loaded it
      }
    }
  }

  /** Hidden: the hub stops sending it here; the shell runs on. */
  detach(): void {
    if (this.state === "open" || this.state === "opening") {
      this.state = "closed";
      this.held = [];
      this.tell("terminal_detach", { session: this.session });
    } else {
      // not shown
    }
  }

  /** Its hub's connection is gone, and with it the stream: shown again once the hub is back, it opens anew. */
  lost(): void {
    if (this.state === "open" || this.state === "opening") {
      this.state = "closed";
    } else {
      // not followed
    }
  }

  /** Tells the hub's terminal something nobody waits an answer of: with the hub gone there is nothing to tell. */
  private tell<K extends "terminal_detach" | "terminal_input" | "terminal_resize">(op: K, args: HubOps[K]["args"]): void {
    const told = async (): Promise<unknown> => this.api().request(op, args);
    void told().catch(() => undefined);
  }

  /** Output of the hub's terminal, as it came (drawn in its order, after the screen). */
  output(data: string, seq: number): void {
    this.replica.receive({ seq, kind: "output", data });
  }

  /** Resolves once everything written to it so far is drawn (the terminal parses writes in order, later). */
  written(): Promise<void> {
    return new Promise((resolve) => this.term.write("", resolve));
  }

  /** Its program exited (told in its stream's order). */
  exited(code: number, seq: number): void {
    this.replica.receive({ seq, kind: "exit", code });
  }

  input(data: string): void {
    this.scrolled = 0; // typing shows the bottom
    if (this.state === "closed" || this.state === "opening") {
      this.held.push(data);
    } else {
      this.send(data);
    }
  }

  private send(data: string): void {
    this.tell("terminal_input", { session: this.session, data });
  }

  resize(cols: number, rows: number): void {
    const width = Math.max(2, Math.floor(cols));
    const height = Math.max(1, Math.floor(rows));
    if (width !== this.term.cols || height !== this.term.rows) {
      this.term.resize(width, height);
      this.tell("terminal_resize", { session: this.session, cols: width, rows: height });
    } else {
      // that size already
    }
  }

  /** Scrolls this client's view of the history (positive: up); returns whether it moved. */
  scroll(lines: number): boolean {
    const history = this.term.buffer.active.baseY;
    const next = Math.max(0, Math.min(history, this.scrolled + lines));
    const moved = next !== this.scrolled;
    this.scrolled = next;
    return moved;
  }

  /** Whether the program in it asked for mouse events (then the wheel is its, not the history's). */
  get mouse(): boolean {
    return this.term.modes.mouseTrackingMode !== "none";
  }

  /** Whether the program in it takes pasted text bracketed. */
  get bracketedPaste(): boolean {
    return this.term.modes.bracketedPasteMode;
  }

  /**
   * The visible rows as ANSI lines, and the cursor on them (undefined while the history is scrolled);
   * `marker` goes before the cursor's cell (the TUI's CURSOR_MARKER puts the terminal's cursor there).
   */
  view(marker?: string): { lines: string[]; cursor: { x: number; y: number } | undefined } {
    const buffer = this.term.buffer.active;
    const top = Math.max(0, buffer.baseY - this.scrolled);
    const cursor = this.scrolled === 0 ? { x: buffer.cursorX, y: buffer.cursorY } : undefined;
    const lines: string[] = [];
    for (let row = 0; row < this.term.rows; row += 1) {
      const line = buffer.getLine(top + row);
      let text = "";
      let style = "";
      for (let column = 0; line !== undefined && column < this.term.cols; column += 1) {
        const cell = line.getCell(column);
        if (cell === undefined || cell.getWidth() === 0) {
          continue; // the second half of a wide character
        } else {
          const next = sgr(cell);
          text += next !== style ? next : "";
          style = next;
          text += marker !== undefined && cursor !== undefined && cursor.y === row && cursor.x === column ? marker : "";
          text += cell.getChars() === "" ? " " : cell.getChars();
        }
      }
      lines.push(`${text}\x1b[0m`);
    }
    return { lines, cursor };
  }

  dispose(): void {
    this.term.dispose();
  }
}
