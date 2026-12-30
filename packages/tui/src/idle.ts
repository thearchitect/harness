// When the window is idle: it waits on nothing of its own (Workbench.busy: no request in flight, no
// read of the read planner's, no window drawing what the store took, no agent starting) and its last frame is written (no render requested). Tests
// wait for that instead of for time: the window in their process by `whenIdle`, the bundle's
// `harness` in a pseudo-terminal by a mark it writes after such a frame when HARNESS_IDLE_MARKS=1 —
// an APC (`ESC _ harness-idle;<input bytes>;<columns>x<rows> ESC \`) a terminal ignores, in the same
// stream as the frame, so the frame is on the test's screen when it reads the mark; the input bytes
// read so far tell the test its keys were taken.

import type { Terminal, TUI } from "@earendil-works/pi-tui";
import type { Workbench } from "#client/workbench/workbench.ts";

/** Whether the window writes its idle marks (a test's pseudo-terminal sets it). */
export const IDLE_MARKS_ENV = "HARNESS_IDLE_MARKS";

/** The idle mark: what the window had read and the size it drew at. */
export function idleMark(inputBytes: number, columns: number, rows: number): string {
  return `\x1b_harness-idle;${inputBytes};${columns}x${rows}\x1b\\`;
}

/**
 * What the window waits on when it is not idle, with what it had read and the size it drew at (a
 * test tells it when its wait fails, or takes a screen that waits on what it holds back itself).
 */
export function busyMark(what: string[], inputBytes: number, columns: number, rows: number): string {
  return `\x1b_harness-busy;${inputBytes};${columns}x${rows};${what.join(",").replace(/[\x00-\x1f;]/g, " ")}\x1b\\`;
}

/** pi-tui's scheduling of a frame: a render requested and not drawn yet; its drawing (one frame, written or found unchanged). */
type RenderState = { renderRequested?: boolean; immediateRenderScheduled?: boolean; renderTimer?: unknown; doRender: () => void };

/** pi-tui's ways to ask for a frame. */
const REQUESTS = ["requestRender", "requestViewRender", "requestImmediateRender"] as const;

/** Whether pi-tui has a frame to draw (pi-internals.test.ts checks these fields still exist). */
export function renderPending(tui: TUI): boolean {
  const state = tui as unknown as RenderState;
  return state.renderRequested === true || state.immediateRenderScheduled === true || state.renderTimer !== undefined;
}

export class IdleWatch {
  private readonly tui: TUI;
  private readonly terminal: Terminal;
  private readonly workbench: Workbench;
  private readonly marks: boolean;
  private inputBytes = 0;
  private waiters: (() => void)[] = [];
  private checking = false;
  /** The last busy mark written (written again only when what the window waits on changes). */
  private lastBusy = "";
  /** What runs once the next frame is drawn (its places known then: a scroll put back). */
  private afterFrames: (() => void)[] = [];
  /** What else the window waits on, of its own drawing (a scroll being put back). */
  waitingOn: () => string[] = () => [];
  /**
   * Whether the last frame changed the screen. A frame asked for again while the last one changed
   * nothing (a component that asks on every draw) is no drawing to wait for: the screen is as it stays.
   */
  private frameChanged = true;
  /** A frame asked for by a change since the last frame (to wait for). */
  private changeAsked = false;
  /** A frame asked for by a component while the last one was drawn (waited for only while frames change). */
  private askedWhileDrawn = false;

  /** What the window waits on now: idle when nothing. */
  waitingNow(): string[] {
    const frame = renderPending(this.tui) && (this.changeAsked || (this.askedWhileDrawn && this.frameChanged));
    return [...this.workbench.busyWith(), ...this.waitingOn(), ...(frame ? [`render (asked by ${this.changeAsked ? "a change" : "its frame"})`] : [])];
  }

  /** Runs `then` once the next frame is drawn. */
  afterFrame(then: () => void): void {
    this.afterFrames.push(then);
  }

  /**
   * Watches `terminal` (the one `tui` draws on): its frames and the input it reads. `input`: the
   * process's input as it comes (the marks count its bytes, every one: the terminal's own answers,
   * some of which pi-tui takes before its input handler, among them).
   */
  constructor(tui: TUI, terminal: Terminal, workbench: Workbench, marks: { input: NodeJS.ReadableStream } | undefined) {
    this.tui = tui;
    this.terminal = terminal;
    this.workbench = workbench;
    this.marks = marks !== undefined;

    // every frame pi-tui draws, written or found unchanged (then it writes nothing)
    const state = tui as unknown as RenderState;
    const render = state.doRender.bind(tui);
    const write = terminal.write.bind(terminal);
    let drawing = false;
    terminal.write = (data: string): void => {
      if (drawing && data !== "") {
        this.frameChanged = true;
      } else {
        // outside a frame (a mark, a query), or nothing
      }
      write(data);
    };
    // who asked for the next frame: a change from outside, or a component while it was drawn
    const requests = tui as unknown as Record<(typeof REQUESTS)[number], (...args: unknown[]) => void>;
    for (const name of REQUESTS) {
      const request = requests[name].bind(tui);
      requests[name] = (...args: unknown[]): void => {
        if (drawing) {
          this.askedWhileDrawn = true;
        } else {
          this.changeAsked = true;
        }
        request(...args);
      };
    }
    state.doRender = (): void => {
      this.frameChanged = false;
      this.changeAsked = false;
      this.askedWhileDrawn = false;
      drawing = true;
      try {
        render();
      } finally {
        drawing = false;
      }
      const after = this.afterFrames;
      this.afterFrames = [];
      for (const then of after) {
        then();
      }
      this.check();
    };
    const start = terminal.start.bind(terminal);
    // input and a resize are looked at too: one that changes nothing on the screen draws no frame
    terminal.start = (onInput, onResize): void => {
      start(
        (data) => {
          onInput(data);
          this.check();
        },
        () => {
          onResize();
          this.check();
        },
      );
      // counted beside the terminal's reading, once it reads (a listener before would take its first bytes)
      marks?.input.on("data", (chunk: Buffer | string) => {
        this.inputBytes += typeof chunk === "string" ? Buffer.byteLength(chunk, "utf8") : chunk.length;
        this.check();
      });
    };
    workbench.onSettled(() => this.check());
  }

  /** Resolves once the window is idle (now, or after what it waits on ends and its frame is drawn). */
  whenIdle(): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.check();
    });
  }

  /** Looked at once the turn that drew or settled has finished (a frame's own writes come first). */
  private check(): void {
    if (!this.checking) {
      this.checking = true;
      setImmediate(() => {
        this.checking = false;
        const waiting = this.waitingNow();
        if (waiting.length > 0) {
          // the next frame or settling looks again; a test learns what it waits on
          const mark = busyMark(waiting, this.inputBytes, this.terminal.columns, this.terminal.rows);
          if (this.marks && mark !== this.lastBusy) {
            this.lastBusy = mark;
            this.terminal.write(mark);
          } else {
            // no test reads marks, or told already
          }
        } else {
          this.lastBusy = "";
          if (this.marks) {
            this.terminal.write(idleMark(this.inputBytes, this.terminal.columns, this.terminal.rows));
          } else {
            // no test reads marks
          }
          const waiters = this.waiters;
          this.waiters = [];
          for (const resolve of waiters) {
            resolve();
          }
        }
      });
    } else {
      // a look is due already
    }
  }
}
