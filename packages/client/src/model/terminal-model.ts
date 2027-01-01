// A terminal as a client shows it (plan polish-3 F), the same for the TUI and the app: a session's
// terminal (its shell, or its prompt editor) on its hub, or a task in a terminal of an agent
// (extension/src/tasks/tty.ts). Its own screen (the terminal core's, terminal/src/screen.ts) gets the
// owner's screen (terminal_open, tty_open) and then its numbered changes — output, size, exit —
// kept by sequence (protocol/replica.ts); the UIs draw its visible rows as ANSI lines and put the
// cursor where it stands. Scrolling the history is this client's own. Input and a session
// terminal's size go to its hub's shell; a task's size is the task's (the model sets it), input goes
// to its agent.

import { Replica } from "#protocol/replica.ts";
import type { HubOps } from "#protocol/hub.ts";
import type { TtyChange } from "#protocol/tty.ts";
import { Screen, type MouseModes } from "#terminal/screen.ts";
import type { KeyModes } from "#terminal/keys.ts";
import { encodeMouse, type MouseAction } from "#terminal/mouse.ts";
import type { HubApi } from "./client-model.ts";

/** History lines a client keeps (the hub keeps as many). */
const SCROLLBACK = 10_000;

/**
 * `closed`: not followed (never shown yet, hidden, its hub gone): whoever shows it opens it. `exited`:
 * its program ended, or could not be opened: opened again only as the operator asks (Enter).
 */
export type TerminalState = "closed" | "opening" | "open" | "exited";

/**
 * What runs in it: the session's shell, its prompt editor on the draft (`prompt:<session>` on the
 * hub; editor_open with the draft as it is when it shows), or a task in a terminal of an agent.
 */
export type TerminalSource = { kind: "shell" } | { kind: "prompt"; draft: () => string } | { kind: "task"; agent: string; task: string };

export class TerminalModel {
  readonly hub: string;
  /** The terminal's id on its hub: the session's id, `prompt:<session id>`, or `tty:<agent>/<task>`. */
  readonly session: string;
  readonly cwd: string;
  readonly program: TerminalSource;
  private readonly api: () => HubApi;
  private readonly screen: Screen;
  private readonly changed: () => void;
  /** Hears why it could not be opened. */
  private readonly failed: (error: unknown) => void;
  state: TerminalState = "closed";
  exitCode: number | undefined;
  /** Lines scrolled up from the bottom (this client's own). */
  private scrolled = 0;
  /** Input typed before the shell runs (shown, not opened yet, or starting): sent, in order, once it runs. */
  private held: string[] = [];
  /** The size this client last gave a session's terminal: given again only when its view's size changes (another client's size comes as a change). */
  private asked: { cols: number; rows: number } | undefined;
  /** The owner's terminal as this client keeps it: its screen, then exactly the changes after it (protocol/replica.ts). */
  private readonly replica: Replica<TtyChange, string>;

  constructor(node: string, session: string, cwd: string, api: () => HubApi, changed: () => void, failed: (error: unknown) => void, program: TerminalSource = { kind: "shell" }) {
    this.hub = node;
    this.session = program.kind === "prompt" ? `prompt:${session}` : program.kind === "task" ? `tty:${program.agent}/${program.task}` : session;
    this.cwd = cwd;
    this.program = program;
    this.api = api;
    this.changed = changed;
    this.failed = failed;
    this.screen = new Screen({ cols: 80, rows: 24, scrollback: SCROLLBACK });
    this.replica = new Replica<TtyChange, string>(
      {
        load: (screen) => {
          this.screen.reset();
          this.scrolled = 0;
          this.screen.write(screen, () => this.changed());
        },
        apply: (change) => {
          switch (change.kind) {
            case "output":
              this.screen.write(change.data, () => this.changed());
              break;
            case "resize":
              // in the stream's order: after what came before it is drawn
              this.screen.write("", () => {
                this.screen.resize(change.cols, change.rows);
                this.changed();
              });
              break;
            case "exit":
              this.state = "exited";
              this.exitCode = change.code;
              this.changed();
              break;
            default:
              throw new Error(`unknown terminal change: ${JSON.stringify(change satisfies never)}`);
          }
        },
      },
      // something it was sent was lost: its screen is asked for again
      () => {
        this.state = "closed";
        void this.open(this.screen.cols, this.screen.rows);
      },
    );
  }

  /** Whether its size is its owner's, never a window's (a task's: the model sets it). */
  get fixed(): boolean {
    return this.program.kind === "task";
  }

  /** What the program asked of the keyboard: the cursor keys' mode, the kitty protocol. */
  get keyModes(): KeyModes {
    return this.screen.keyModes;
  }

  /** What the program asked of the mouse: which events, in which encoding (terminal/src/mouse.ts). */
  get mouseModes(): MouseModes {
    return this.screen.mouseModes;
  }

  get cols(): number {
    return this.screen.cols;
  }

  get rows(): number {
    return this.screen.rows;
  }

  /** Shows it at a size (a task's: its own): its owner starts the shell (again after it exited) and sends its screen. A failure is told, once. */
  async open(cols: number, rows: number): Promise<void> {
    if (this.state === "opening" || this.state === "open") {
      return;
    } else {
      this.state = "opening";
      this.exitCode = undefined;
      // what the owner sends from now on waits for the screen, which names the last it includes
      this.replica.reload();
      const program = this.program;
      let answer: { screen: string; seq: number; cols?: number; rows?: number; exited?: number };
      try {
        switch (program.kind) {
          case "prompt": {
            const size = this.given(cols, rows);
            answer = await this.api().request("editor_open", { session: this.session.slice("prompt:".length), text: program.draft(), cwd: this.cwd, ...size });
            break;
          }
          case "shell": {
            const size = this.given(cols, rows);
            answer = await this.api().request("terminal_open", { session: this.session, cwd: this.cwd, ...size });
            break;
          }
          case "task":
            answer = await this.api().request("tty_open", { agent: program.agent, task: program.task });
            break;
          default:
            throw new Error(`unknown terminal source: ${JSON.stringify(program satisfies never)}`);
        }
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
      if (answer.cols !== undefined && answer.rows !== undefined) {
        this.screen.resize(answer.cols, answer.rows); // the task's size, before its screen is drawn
      } else {
        // a session's terminal: the size it was given
      }
      // open from here on (a task whose program ended: exited): what was typed meanwhile goes first, in order, then typing goes straight
      this.state = this.state !== "opening" ? this.state : answer.exited !== undefined ? "exited" : "open";
      this.exitCode = answer.exited ?? this.exitCode;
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

  /** A session's terminal shown at a size: its screen takes it, and it is what the hub is given. */
  private given(cols: number, rows: number): { cols: number; rows: number } {
    this.screen.resize(cols, rows);
    this.asked = { cols: this.screen.cols, rows: this.screen.rows };
    return this.asked;
  }

  /** Hidden: its owner stops sending it here; the program runs on. */
  detach(): void {
    if (this.state === "open" || this.state === "opening") {
      this.state = "closed";
      this.held = [];
      const program = this.program;
      if (program.kind === "task") {
        const told = async (): Promise<unknown> => this.api().request("tty_detach", { agent: program.agent, task: program.task });
        void told().catch(() => undefined);
      } else {
        this.tell("terminal_detach", { session: this.session });
      }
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

  /** A change of the owner's terminal, as it came (drawn in its order, after the screen). */
  change(change: TtyChange): void {
    this.replica.receive(change);
  }

  /** Output of the hub's terminal, as it came (drawn in its order, after the screen). */
  output(data: string, seq: number): void {
    this.replica.receive({ seq, kind: "output", data });
  }

  /** The size another client gave the hub's terminal, in its stream's order. */
  sized(cols: number, rows: number, seq: number): void {
    this.replica.receive({ seq, kind: "resize", cols, rows });
  }

  /** Its program exited (told in its stream's order). */
  exited(code: number, seq: number): void {
    this.replica.receive({ seq, kind: "exit", code });
  }

  /** Resolves once everything written to it so far is drawn (the terminal parses writes in order, later). */
  written(): Promise<void> {
    return this.screen.written();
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
    const program = this.program;
    if (program.kind === "task") {
      // a task's input is its agent's: the operator's text for the task, as given
      const told = async (): Promise<unknown> => this.api().call(program.agent, { type: "harness_task_send", taskId: program.task, text: data });
      void told().catch((error: unknown) => this.failed(error));
    } else {
      this.tell("terminal_input", { session: this.session, data });
    }
  }

  /** The size a window gives a session's terminal (a task's is its own: nothing). */
  resize(cols: number, rows: number): void {
    const width = Math.max(2, Math.floor(cols));
    const height = Math.max(1, Math.floor(rows));
    if (this.fixed) {
      // the task's size: the model sets it
    } else if (this.asked === undefined || width !== this.asked.cols || height !== this.asked.rows) {
      this.asked = { cols: width, rows: height };
      this.screen.resize(width, height);
      this.tell("terminal_resize", { session: this.session, cols: width, rows: height });
    } else {
      // that size given already
    }
  }

  /** Scrolls this client's view of the history (positive: up); returns whether it moved. */
  scroll(lines: number): boolean {
    const history = this.screen.history;
    const next = Math.max(0, Math.min(history, this.scrolled + lines));
    const moved = next !== this.scrolled;
    this.scrolled = next;
    return moved;
  }

  /**
   * The pointer to the program, in the encoding it asked for (terminal/src/mouse.ts), as the TUI and
   * the web both send it; an event its mode does not report is nothing. Whether it was sent.
   */
  pointer(action: MouseAction): boolean {
    const encoded = encodeMouse(action, this.screen.mouseModes);
    if ("bytes" in encoded) {
      this.input(encoded.bytes);
      return true;
    } else {
      return false; // its mode reports no such event
    }
  }

  /** Whether the program in it asked for mouse events (then the wheel is its, not the history's). */
  get mouse(): boolean {
    return this.screen.mouseModes.tracking !== "none";
  }

  /** Whether the program in it takes pasted text bracketed. */
  get bracketedPaste(): boolean {
    return this.screen.bracketedPaste;
  }

  /**
   * The visible rows as ANSI lines, and the cursor on them (undefined while the history is scrolled);
   * `marker` goes before the cursor's cell (the TUI's CURSOR_MARKER puts the terminal's cursor there).
   * `room`: the rows a view has for it, fewer than the screen's (a task's size is its own): the rows
   * around the cursor, the bottom ones when it stands below them.
   */
  view(marker?: string, room?: number): { lines: string[]; cursor: { x: number; y: number } | undefined; top: number } {
    const drawn = this.screen.view(this.scrolled, marker);
    if (room === undefined || room >= drawn.lines.length) {
      return { ...drawn, top: 0 };
    } else {
      const height = Math.max(1, room);
      const top = drawn.cursor !== undefined && drawn.cursor.y >= height ? Math.min(drawn.lines.length - height, drawn.cursor.y - height + 1) : 0;
      return { lines: drawn.lines.slice(top, top + height), cursor: drawn.cursor !== undefined ? { x: drawn.cursor.x, y: drawn.cursor.y - top } : undefined, top };
    }
  }

  dispose(): void {
    this.screen.dispose();
  }
}
