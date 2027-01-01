// The operator's terminal of a session (plan polish-3 F): a shell in a pseudo-terminal in the
// session's directory, held by the hub (an agent unloads when idle; the terminal lives on). One per
// session, kept until its shell exits or the hub closes. Its screen is the terminal core's
// (terminal/src/stream.ts: a headless xterm with 10 000 lines of history, its changes numbered), so a
// client that opens it gets the screen as it is (serialized) and then the stream; every client sees
// the same screen, the size is the last one a client sent.

import { ScreenStream } from "#terminal/stream.ts";
import { spawnPty, type PtyProcess } from "#terminal/pty.ts";
import type { TtyChange } from "#protocol/tty.ts";
import type { HubEvent } from "#protocol/hub.ts";

/** History lines a terminal keeps. */
export const TERMINAL_SCROLLBACK = 10_000;

type TerminalEvent = Extract<HubEvent, { ev: "terminal_output" | "terminal_resize" | "terminal_exit" }>;

/** Who gets a terminal's events: a client connection (by identity). */
export type Viewer = object;

/** What runs in a terminal: the user's shell, or the prompt editor on a draft's file. */
type Program = { kind: "shell" } | { kind: "editor"; command: string; file: string; closed: (code: number) => void };

type Term = {
  /** The session's id, or `prompt:<session id>` for its prompt editor. */
  session: string;
  cwd: string;
  program: Program;
  /** Its screen and the numbered changes of it: it outlives a shell that exits (Enter starts another on it). */
  stream: ScreenStream;
  pty: PtyProcess | undefined;
  viewers: Set<Viewer>;
  /**
   * Input that came before the shell was ready, written once it is: a starting shell sets its
   * terminal up (readline, fish) and discards what was typed before (TCSAFLUSH). Ready: its first
   * output, then a pause of READY_QUIET_MS (the prompt drawn). Undefined: ready.
   */
  held: string[] | undefined;
  readyTimer: ReturnType<typeof setTimeout> | undefined;
};

/** The pause after a starting shell's output that says its prompt is drawn. */
const READY_QUIET_MS = 40;

export type TerminalLog = (event: { event: "terminal_started"; session: string; cwd: string; pid: number } | { event: "terminal_exited"; session: string; code: number }) => void;

/** A change of a terminal's stream as its viewers are told it. */
function eventOf(session: string, change: TtyChange): TerminalEvent {
  switch (change.kind) {
    case "output":
      return { ev: "terminal_output", session, data: change.data, seq: change.seq };
    case "resize":
      return { ev: "terminal_resize", session, cols: change.cols, rows: change.rows, seq: change.seq };
    case "exit":
      return { ev: "terminal_exit", session, code: change.code, seq: change.seq };
    default:
      throw new Error(`unknown terminal change: ${JSON.stringify(change satisfies never)}`);
  }
}

export class Terminals {
  private readonly terms = new Map<string, Term>();
  private readonly send: (viewer: Viewer, event: TerminalEvent) => void;
  private readonly log: TerminalLog;

  constructor(send: (viewer: Viewer, event: TerminalEvent) => void, log: TerminalLog) {
    this.send = send;
    this.log = log;
  }

  /**
   * A client shows a session's terminal: it starts (again, after its shell exited) and the client
   * gets the screen as it is; the stream follows.
   */
  async open(viewer: Viewer, session: string, cwd: string, cols: number, rows: number, program: Program = { kind: "shell" }): Promise<{ screen: string; seq: number }> {
    const known = this.terms.get(session);
    const term = known ?? this.made(session, cwd, cols, rows, program);
    if (term.pty === undefined) {
      this.start(term, cols, rows);
    } else {
      this.resize(session, cols, rows);
    }
    // the screen once every change that came before is in it; the changes after go to the viewer too
    term.viewers.add(viewer);
    const { screen, seq } = await term.stream.snapshot();
    return { screen, seq };
  }

  input(session: string, data: string): void {
    const term = this.terms.get(session);
    if (term?.held !== undefined) {
      term.held.push(data);
    } else {
      term?.pty?.write(data);
    }
  }

  resize(session: string, cols: number, rows: number): void {
    const term = this.terms.get(session);
    const width = Math.max(2, Math.floor(cols));
    const height = Math.max(1, Math.floor(rows));
    if (term !== undefined && (term.stream.screen.cols !== width || term.stream.screen.rows !== height)) {
      if (term.pty !== undefined) {
        term.pty.resize(width, height);
      } else {
        term.stream.resize(width, height);
      }
    } else {
      // no such terminal, or that size already
    }
  }

  /** A client hides it: the shell runs on, its screen keeps up here. */
  detach(viewer: Viewer, session: string): void {
    this.terms.get(session)?.viewers.delete(viewer);
  }

  disconnect(viewer: Viewer): void {
    for (const term of this.terms.values()) {
      term.viewers.delete(viewer);
    }
  }

  /** The hub closes: every shell ends. */
  closeAll(): void {
    for (const term of this.terms.values()) {
      clearTimeout(term.readyTimer);
      term.pty?.kill("SIGHUP");
      term.stream.dispose();
    }
    this.terms.clear();
  }

  /**
   * A session's prompt editor (`prompt:<session>`): `command` on the draft's file in a terminal like
   * the session's own; when it exits the terminal goes and `closed` reads the file. Open already:
   * the client gets its screen, nothing starts again.
   */
  async openEditor(viewer: Viewer, session: string, cwd: string, cols: number, rows: number, command: string, file: string, closed: (code: number) => void): Promise<{ screen: string; seq: number }> {
    return this.open(viewer, `prompt:${session}`, cwd, cols, rows, { kind: "editor", command, file, closed });
  }

  /** Whether a session's prompt editor runs. */
  editing(session: string): boolean {
    return this.terms.get(`prompt:${session}`)?.pty !== undefined;
  }

  private made(session: string, cwd: string, cols: number, rows: number, program: Program): Term {
    const stream = new ScreenStream({ cols, rows, scrollback: TERMINAL_SCROLLBACK });
    const term: Term = { session, cwd, program, stream, pty: undefined, viewers: new Set(), held: undefined, readyTimer: undefined };
    // to the viewers in the screen's order: a viewer added before a snapshot gets what came after it
    stream.onChange((change) => {
      for (const viewer of term.viewers) {
        this.send(viewer, eventOf(term.session, change));
      }
    });
    this.terms.set(session, term);
    return term;
  }

  private start(term: Term, cols: number, rows: number): void {
    const shell = process.env.SHELL !== undefined && process.env.SHELL !== "" ? process.env.SHELL : "/bin/sh";
    const program = term.program;
    // an editor's command may carry arguments ($HARNESS_EDITOR="code --wait"): the shell runs it on the file
    const [file, args] = program.kind === "shell" ? [shell, []] : ["/bin/sh", ["-c", `${program.command} "$1"`, "harness-editor", program.file]];
    term.held = [];
    const pty: PtyProcess = spawnPty(term.stream, {
      file,
      args,
      cwd: term.cwd,
      cols,
      rows,
      env: { ...process.env, TERM: "xterm-256color", HARNESS_SESSION: term.session },
      onRaw: () => {
        if (term.held !== undefined && term.pty === pty) {
          // starting: ready once its output pauses
          clearTimeout(term.readyTimer);
          term.readyTimer = setTimeout(() => {
            const held = term.held ?? [];
            term.held = undefined;
            for (const typed of held) {
              pty.write(typed);
            }
          }, READY_QUIET_MS);
        } else {
          // ready
        }
      },
    });
    term.pty = pty;
    this.log({ event: "terminal_started", session: term.session, cwd: term.cwd, pid: pty.pid });
    pty.onExit((exitCode) => {
      clearTimeout(term.readyTimer);
      term.held = undefined;
      if (term.pty === pty) {
        term.pty = undefined;
        this.log({ event: "terminal_exited", session: term.session, code: exitCode });
        term.stream.exit(exitCode);
        if (program.kind === "editor") {
          // the editor's terminal ends with it, once its exit is told; its file is the draft now
          void term.stream.snapshot().then(() => {
            term.stream.dispose();
            this.terms.delete(term.session);
            program.closed(exitCode);
          });
        } else {
          // a shell's terminal stays: Enter starts another
        }
      } else {
        // a shell started again meanwhile
      }
    });
  }
}
