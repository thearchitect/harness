// How a command of the session runs, for bash and command tasks alike: in the session's shell
// (shell.ts) and its own process group, with the session's environment and secrets, its output
// kept whole in a directory of its own — stdout.log, stderr.log and combined.log (both streams in
// the order they came) — with each stream's size as it grows. What the model is told of it is
// command-result.ts's.

import { getShellConfig, SHELL_COMMAND_ENV_VAR, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { delimiter, join } from "node:path";
import { terminalText } from "#protocol/terminal-text.ts";
import { outputExcerpt, outputFits, RESULT_MAX_BYTES } from "./command-result.ts";
import { operatorEnv } from "../core/provider-gate.ts";
import { sessionSecrets } from "./secrets.ts";
import type { ShellLaunch } from "./shell.ts";

export type OutputStream = "stdout" | "stderr";

/** A command's logs: one per stream, and both in the order they came. */
export type LogStream = OutputStream | "combined";

export type CommandLogs = { dir: string } & Record<LogStream, string>;

export type StreamSize = { bytes: number; lines: number };

export type OutputSizes = Record<LogStream, StreamSize>;

/** The logs of a command whose output goes to `dir`. */
export function commandLogs(dir: string): CommandLogs {
  return { dir, stdout: join(dir, "stdout.log"), stderr: join(dir, "stderr.log"), combined: join(dir, "combined.log") };
}

/** The directory of one command's logs: `<session workspace>/<kind>/<time>-<call>`. */
export function commandLogDir(workspace: string, kind: "bash" | "tasks", toolCallId: string): string {
  return join(workspace, kind, `${Date.now()}-${toolCallId.slice(-8)}`);
}

/** How a log is opened: a file appended to (a test gives one in the state it needs). */
export type OpenLog = (path: string) => WriteStream;

const openFile: OpenLog = (path) => createWriteStream(path, { flags: "a" });

/** Bytes and lines of a stream as it grows: a last line without its newline counts. */
class Counter {
  private bytes = 0;
  private newlines = 0;
  private endsWithNewline = true;

  add(chunk: Buffer): void {
    if (chunk.length > 0) {
      this.bytes += chunk.length;
      for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, at + 1)) {
        this.newlines += 1;
      }
      this.endsWithNewline = chunk[chunk.length - 1] === 10;
    } else {
      // nothing came
    }
  }

  size(): StreamSize {
    return { bytes: this.bytes, lines: this.newlines + (this.bytes > 0 && !this.endsWithNewline ? 1 : 0) };
  }
}

/**
 * A command's output as it comes, written whole to its three logs. A log that cannot be written
 * (its directory gone) loses its file only: the sizes go on, and closing tells the end all the same.
 */
export class CommandOutput {
  readonly logs: CommandLogs;
  private readonly files: Record<LogStream, WriteStream>;
  private readonly counters: Record<LogStream, Counter> = { stdout: new Counter(), stderr: new Counter(), combined: new Counter() };
  /** The combined output's first RESULT_MAX_BYTES: all of it while it fits the answer, the excerpt's start after. */
  private start: Buffer[] = [];
  private startBytes = 0;
  /** Its last RESULT_MAX_BYTES at least, for the excerpt's end. */
  private end: Buffer[] = [];
  private endBytes = 0;

  constructor(dir: string, openLog: OpenLog = openFile) {
    this.logs = commandLogs(dir);
    mkdirSync(dir, { recursive: true });
    this.files = { stdout: openLog(this.logs.stdout), stderr: openLog(this.logs.stderr), combined: openLog(this.logs.combined) };
    for (const file of Object.values(this.files)) {
      file.on("error", () => undefined);
    }
  }

  write(stream: OutputStream, chunk: Buffer): void {
    if (this.startBytes < RESULT_MAX_BYTES) {
      const kept = chunk.subarray(0, RESULT_MAX_BYTES - this.startBytes);
      this.start.push(kept);
      this.startBytes += kept.length;
    } else {
      // the start is kept: the rest goes to the end and the logs
    }
    this.end.push(chunk);
    this.endBytes += chunk.length;
    while (this.end.length > 1 && this.endBytes - this.end[0]!.length >= RESULT_MAX_BYTES) {
      this.endBytes -= this.end.shift()!.length;
    }
    for (const log of [stream, "combined"] as const) {
      this.counters[log].add(chunk);
      if (this.files[log].writable) {
        this.files[log].write(chunk);
      } else {
        // its file could not be written: the size goes on
      }
    }
  }

  sizes(): OutputSizes {
    return { stdout: this.counters.stdout.size(), stderr: this.counters.stderr.size(), combined: this.counters.combined.size() };
  }

  /**
   * The whole combined output when it fits the answer, else undefined; as a terminal's lines would
   * show it (terminal-text.ts): what the model and the operator's row read, never escapes.
   */
  fitting(): string | undefined {
    return outputFits(this.sizes()) ? terminalText(Buffer.concat(this.start).toString("utf8")) : undefined;
  }

  /** What the model is shown of it: the whole output when it fits, else its excerpt (command-result.ts `outputExcerpt`). */
  shown(): string {
    const whole = this.fitting();
    if (whole !== undefined) {
      return whole;
    } else {
      const total = this.sizes().combined;
      const held = total.bytes <= RESULT_MAX_BYTES; // too many lines, all of them held: the end is the whole too
      const head = terminalText(Buffer.concat(this.start).toString("utf8"));
      const tail = terminalText(Buffer.concat(this.end).toString("utf8"));
      return outputExcerpt(head, tail, held, total, this.logs.combined);
    }
  }

  /** Resolves once every log is closed: whole on disk, or failed. */
  close(): Promise<void> {
    return Promise.all(
      Object.values(this.files).map(
        (file) =>
          new Promise<void>((resolve) => {
            if (file.closed) {
              resolve(); // closed already (its file could not be written): no close is to come
            } else {
              file.once("close", () => resolve());
              file.end();
            }
          }),
      ),
    ).then(() => undefined);
  }
}

export type Spawner = (command: string, options: { cwd: string; env: Record<string, string | undefined>; shell: ShellLaunch }) => ChildProcess;

/** The shell bash runs in (its settings', else bash, else sh), its prefix before the command, in a group of its own. */
export const spawnShell: Spawner = (command, options) => {
  const shell = getShellConfig(options.shell.shellPath);
  const script = `${options.shell.commandPrefix}\n${command}`;
  // how the shell takes its command, as the library's shell configuration says
  const transport = shell.commandTransport ?? "argv";
  const spawnWith = (args: string[], env: Record<string, string | undefined>): ChildProcess => nodeSpawn(shell.shell, args, { cwd: options.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  switch (transport) {
    case "argv":
      return spawnWith([...shell.args, script], options.env);
    case "env":
      return spawnWith(shell.args, { ...options.env, [SHELL_COMMAND_ENV_VAR]: script });
    case "stdin":
      // stdin is the command's own input (task_send writes to it): a shell reading its command there cannot run one
      throw new Error(`the shell ${shell.shell} takes its command on stdin, which belongs to the command here: set another shell (shellPath)`);
    default:
      throw new Error(`unknown command transport ${JSON.stringify(transport satisfies never)}`);
  }
};

/** Signals a command's whole process group. */
export function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // the group is already gone
  }
}

/** Grace between SIGTERM and SIGKILL of a stopped command's group. */
export const STOP_GRACE_MS = 5000;

/**
 * After a command's processes ended with its pipes still open (held by a process left behind),
 * how long they stay quiet before its output counts as whole: what was written before the end is
 * read within it (the kernel's pipe buffers are read on the next turns, whose order to the exit is
 * the system's).
 */
export const EXIT_QUIET_MS = 100;

/** How a command run to its end ended: its exit (or the signal that ended it), the caller's abort, its timeout. */
export type RunEnd = { how: "exit" | "aborted" | "timeout"; exitCode: number | undefined; signal: string | undefined; ms: number };

/**
 * A command still running when it was handed over (`RunOptions.handover`): its process and output,
 * whole so far and going on, for whoever runs it on (tasks/command.ts `Commands.adopt`); when it
 * started.
 */
export type Handed = { how: "handed"; child: ChildProcess; output: CommandOutput; startedAt: number; ms: number };

export type RunOptions = {
  command: string;
  cwd: string;
  shell: ShellLaunch;
  env: Record<string, string | undefined>;
  output: CommandOutput;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Each piece of output as it comes. */
  onData?: (text: string) => void;
  spawner?: Spawner;
  /**
   * The command is handed over, still running, once this resolves (the operator's /background):
   * the run lets it go, its output not closed, and resolves as `handed`.
   * A command that ended (its shell exited) or is being stopped first is not handed over.
   */
  handover?: Promise<void>;
};

/**
 * Runs a command to its end (bash): no stdin; an abort or the timeout stops its group (SIGTERM,
 * SIGKILL after the grace). Resolves once its logs are whole on disk. The output is whole when
 * the pipes close, or when they stay quiet a moment after the shell's exit (EXIT_QUIET_MS since
 * the last piece): what was written before the exit arrives in that moment, and a descendant left
 * in the background may hold them for as long as it lives.
 */
export function runToEnd(options: RunOptions): Promise<RunEnd | Handed> {
  const started = Date.now();
  const child = (options.spawner ?? spawnShell)(options.command, { cwd: options.cwd, env: options.env, shell: options.shell });
  child.stdin?.end();
  let stopped: "aborted" | "timeout" | undefined;
  let quietTimer: NodeJS.Timeout | undefined;
  let received = 0;
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined;

  return new Promise<RunEnd | Handed>((resolve) => {
    let settled = false;
    const settle = (exitCode: number | undefined, signal: string | undefined): void => {
      if (settled) {
        return; // "error", "close" and the quiet pipes may each come
      } else {
        settled = true;
        clearTimeout(timeoutTimer);
        clearTimeout(quietTimer);
        options.signal?.removeEventListener("abort", onAbort);
        child.stdout?.destroy();
        child.stderr?.destroy();
        const how = stopped ?? "exit";
        void options.output.close().then(() => resolve({ how, exitCode, signal, ms: Date.now() - started }));
      }
    };
    const stop = (why: "aborted" | "timeout"): void => {
      if (stopped === undefined && !settled) {
        stopped = why;
        killGroup(child, "SIGTERM");
        // also after the end: a descendant that outlived the shell, holding no pipe, goes with the group
        setTimeout(() => killGroup(child, "SIGKILL"), STOP_GRACE_MS).unref();
      } else {
        // stopping already, or ended
      }
    };
    // after the exit: the pipes quiet a moment (each piece restarts it), then the output is whole.
    // Decided after the loop's next look at the pipes (setImmediate: after its poll), never in the
    // timer's own turn: a loop held up longer than the quiet runs timers before reading what came.
    const quiet = (): void => {
      clearTimeout(quietTimer);
      const seen = received;
      quietTimer = setTimeout(
        () => setImmediate(() => (received !== seen ? quiet() : settle(exited?.code ?? undefined, exited?.signal ?? undefined))),
        EXIT_QUIET_MS,
      );
    };
    const receive = (stream: OutputStream, chunk: Buffer): void => {
      received += 1;
      options.output.write(stream, chunk);
      options.onData?.(chunk.toString("utf8"));
      if (exited !== undefined) {
        quiet(); // output after the shell's exit: read on
      } else {
        // running
      }
    };
    const onAbort = (): void => stop("aborted");
    const timeoutTimer = options.timeoutMs !== undefined ? setTimeout(() => stop("timeout"), options.timeoutMs) : undefined;

    const onStdout = (chunk: Buffer): void => receive("stdout", chunk);
    const onStderr = (chunk: Buffer): void => receive("stderr", chunk);
    const onError = (error: Error): void => {
      receive("stderr", Buffer.from(`[harness] the command could not run: ${error.message}\n`));
      settle(undefined, undefined);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      exited = { code, signal };
      quiet();
    };
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => settle(code ?? undefined, signal ?? undefined);
    child.stdout?.on("data", onStdout);
    child.stderr?.on("data", onStderr);
    child.on("error", onError);
    child.on("exit", onExit);
    child.on("close", onClose);

    // handed over while it runs: let go of, as it is, nothing of it closed
    void options.handover?.then(() => {
      if (settled || stopped !== undefined || exited !== undefined) {
        // it ends here: its end is this call's
      } else {
        settled = true;
        clearTimeout(timeoutTimer);
        options.signal?.removeEventListener("abort", onAbort);
        child.stdout?.off("data", onStdout);
        child.stderr?.off("data", onStderr);
        child.off("error", onError);
        child.off("exit", onExit);
        child.off("close", onClose);
        resolve({ how: "handed", child, output: options.output, startedAt: started, ms: Date.now() - started });
      }
    });
    if (options.signal?.aborted === true) {
      stop("aborted");
    } else {
      options.signal?.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * The environment of the session's commands: the agent's with the system's own proxy, pi's managed binaries first on PATH,
 * the session and model in PI_* variables, the session's secrets.
 */
export function commandEnv(ctx: ExtensionContext, agentDir: string): Record<string, string | undefined> {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const binDir = join(agentDir, "bin");
  const path = process.env[pathKey] ?? "";
  const sessionFile = ctx.sessionManager.getSessionFile();
  return {
    ...operatorEnv(),
    [pathKey]: path.split(delimiter).includes(binDir) ? path : [binDir, path].filter((entry) => entry !== "").join(delimiter),
    PI_SESSION_ID: ctx.sessionManager.getSessionId(),
    PI_SESSION_FILE: sessionFile,
    PI_PROVIDER: ctx.model?.provider,
    PI_MODEL: ctx.model?.id,
    PI_REASONING_LEVEL: ctx.thinkingLevel,
    ...sessionSecrets.env(ctx.sessionManager.getSessionId()),
  };
}
