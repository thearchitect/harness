// A program in a pseudo-terminal whose screen a ScreenStream keeps, or a screen a test reads frame by
// frame (node-pty; Node's alone, the core's one file that is not isomorphic). What it writes goes to
// its target (through `transform`: the session's secrets masked), the terminal's answers to its
// questions go back to it, a new size goes to both in order. It leads a session and a process group
// of its own (forkpty): `kill` signals the group.

import nodePty from "node-pty";
import type { Screen } from "./screen.ts";

/** Where a program's screen is kept: a ScreenStream, or a test's own writer to a Screen. */
export type PtyTarget = {
  readonly screen: Screen;
  /** What it wrote. */
  output(data: string): void;
  /** The size it was given, in the order of what it wrote before. */
  resize(cols: number, rows: number): void;
};

export type PtyOptions = {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  /** Its size to start at: the screen takes it first. */
  cols: number;
  rows: number;
  /** What it wrote as the stream takes it (undefined: as it came). */
  transform?: (data: string) => string;
  /** Each piece it wrote, as it came, before the stream takes it. */
  onRaw?: (data: string) => void;
  /** Where the terminal's answers to the program go (a test counts what its window read): straight to the program when none. */
  reply?: (data: string) => void;
};

export type PtyProcess = {
  readonly pid: number;
  /** Input, as a terminal sends it. */
  write(data: string): void;
  /** A new size: the program is told (SIGWINCH), the screen takes it in the order of what came before. */
  resize(cols: number, rows: number): void;
  /** Signals its process group; a group gone already is no error. */
  kill(signal: NodeJS.Signals): void;
  /** Signals the program alone (it ends what it started itself); one gone already is no error. */
  signal(signal: NodeJS.Signals): void;
  /** Its exit: the code, and the signal that ended it if one did. Once. */
  onExit(listener: (code: number, signal: string | undefined) => void): void;
};

/** The names of signals by number, as node-pty reports them. */
const SIGNALS: Record<number, string> = { 1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 6: "SIGABRT", 9: "SIGKILL", 13: "SIGPIPE", 14: "SIGALRM", 15: "SIGTERM" };

export function spawnPty(stream: PtyTarget, options: PtyOptions): PtyProcess {
  const screen = stream.screen;
  const env = Object.fromEntries(Object.entries(options.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const cols = Math.max(2, Math.floor(options.cols));
  const rows = Math.max(1, Math.floor(options.rows));
  stream.resize(cols, rows);
  const pty = nodePty.spawn(options.file, options.args, { name: env.TERM ?? "xterm-256color", cols, rows, cwd: options.cwd, env });
  let running = true;
  // the terminal answers what the program asks of it (device attributes, colours, the cursor's place): programs wait for it
  const replies = screen.onReply((data) => {
    if (!running) {
      // exited: nobody reads
    } else if (options.reply !== undefined) {
      options.reply(data);
    } else {
      pty.write(data);
    }
  });
  pty.onData((data) => {
    options.onRaw?.(data);
    stream.output(options.transform !== undefined ? options.transform(data) : data);
  });
  const exits: ((code: number, signal: string | undefined) => void)[] = [];
  pty.onExit(({ exitCode, signal }) => {
    running = false;
    replies.dispose();
    const name = signal !== undefined && signal !== 0 ? (SIGNALS[signal] ?? `signal ${signal}`) : undefined;
    for (const listener of exits) {
      listener(exitCode, name);
    }
  });
  return {
    pid: pty.pid,
    write: (data) => {
      if (running) {
        pty.write(data);
      } else {
        // exited: nobody reads
      }
    },
    resize: (cols, rows) => {
      const width = Math.max(2, Math.floor(cols));
      const height = Math.max(1, Math.floor(rows));
      if (running) {
        pty.resize(width, height);
      } else {
        // exited: the screen keeps its last size
      }
      stream.resize(width, height);
    },
    kill: (signal) => {
      try {
        process.kill(-pty.pid, signal);
      } catch {
        try {
          pty.kill(signal);
        } catch {
          // the program is gone already
        }
      }
    },
    signal: (signal) => {
      try {
        process.kill(pty.pid, signal);
      } catch {
        // the program is gone already
      }
    },
    onExit: (listener) => {
      exits.push(listener);
    },
  };
}
