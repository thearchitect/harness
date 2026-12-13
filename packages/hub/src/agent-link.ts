// One harness-agent process and its HAP stream. The hub writes requests and commands to it and
// fans its records out: responses go to the connection that asked (ids are rewritten per
// connection, so two clients' ids never collide), everything else to every attached connection.
//
// The exit is told after the last record of the agent's stream: once the process has exited and
// its stream has ended, whichever comes first (Node gives no order between the two). Stopping is
// a request: the hub ends its side of the stream, the agent writes its last records and exits.

import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Duplex } from "node:stream";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import { SUBAGENT_ENV, type SubagentLaunch } from "#protocol/state.ts";

export type AgentRecord = { type?: unknown; id?: unknown; [key: string]: unknown };

export type AgentLaunch = {
  /** The agent's command line: an executable and its first arguments. */
  command: string[];
  cwd: string;
  sessionFile?: string;
  /** A new session's id (with no sessionFile). */
  sessionId?: string;
  parentSession?: string;
  /**
   * The child's subagent launch, passed as JSON in its environment (SUBAGENT_ENV), never on its
   * command line: its role is any text, and process scanners read command lines (magic-context's
   * migration guard takes one with `pi-coding-agent` in it for a Pi harness).
   */
  subagent?: SubagentLaunch;
  env: Record<string, string | undefined>;
  logPath: string;
};

export class AgentLink {
  readonly process: ChildProcess;
  private readonly stream: Duplex;
  private readonly listeners = new Set<(record: AgentRecord) => void>();
  private readonly exitListeners = new Set<(code: number | null, error?: string) => void>();
  private exited = false;
  /** How the process ended, once it did. */
  private exit: { code: number | null; error: string | undefined } | undefined;
  /** Whether the agent's stream may still bring records. */
  private streamOpen = true;
  /** Settles when the agent's log has everything its stdout and stderr wrote (both ended, the file closed). */
  readonly logWritten: Promise<void>;

  constructor(launch: AgentLaunch) {
    mkdirSync(dirname(launch.logPath), { recursive: true });
    const log = createWriteStream(launch.logPath, { flags: "a" });
    this.logWritten = new Promise((resolve) => log.on("close", () => resolve()));
    const [executable, ...prefix] = launch.command;
    if (executable === undefined) {
      throw new Error("the agent command is empty");
    } else {
      const args = [
        ...prefix,
        "--cwd",
        launch.cwd,
        ...(launch.sessionFile !== undefined ? ["--session-file", launch.sessionFile] : []),
        ...(launch.sessionId !== undefined ? ["--session-id", launch.sessionId] : []),
        ...(launch.parentSession !== undefined ? ["--parent-session", launch.parentSession] : []),
      ];
      const env = { ...launch.env, [SUBAGENT_ENV]: launch.subagent !== undefined ? JSON.stringify(launch.subagent) : undefined };
      this.process = spawn(executable, args, { cwd: launch.cwd, env, stdio: ["ignore", "pipe", "pipe", "pipe"] });
      // the log closes when both outputs have ended: what the agent wrote last (its stack) is in it
      let outputs = 0;
      for (const output of [this.process.stdout, this.process.stderr]) {
        if (output !== null) {
          outputs += 1;
          output.pipe(log, { end: false });
          output.on("close", () => {
            outputs -= 1;
            if (outputs === 0) {
              log.end();
            } else {
              // the other one still writes
            }
          });
        } else {
          // not piped
        }
      }
      const stream = this.process.stdio[3];
      if (stream === null || stream === undefined) {
        throw new Error("the agent has no HAP stream");
      } else {
        this.stream = stream as Duplex;
      }
      const decoder = new LineDecoder();
      const deliver = (lines: string[]): void => {
        for (const line of lines) {
          const decoded = decodeRecord(line);
          if (decoded.ok) {
            for (const listener of this.listeners) {
              listener(decoded.record);
            }
          } else {
            log.write(`[node] malformed record from the agent: ${decoded.error}\n`);
          }
        }
      };
      this.stream.on("data", (chunk: Buffer) => deliver(decoder.push(chunk)));
      // its end: every record it wrote has been delivered
      const ended = (): void => {
        if (this.streamOpen) {
          this.streamOpen = false;
          deliver(decoder.end());
          this.finish();
        } else {
          // ended already
        }
      };
      this.stream.on("end", ended);
      this.stream.on("close", ended);
      this.stream.on("error", (error) => {
        log.write(`[node] the agent's stream failed: ${error.message}\n`);
        ended();
      });
      // a process that never started has no stream to wait for
      this.process.on("error", (error) => {
        this.exit ??= { code: null, error: error.message };
        ended();
        this.finish();
      });
      this.process.on("exit", (code) => {
        this.exit ??= { code, error: undefined };
        this.finish();
      });
    }
  }

  /** Tells the exit once the process has ended and its stream has: after its last record. */
  private finish(): void {
    if (this.exited) {
      return; // told already
    } else if (this.exit === undefined || this.streamOpen) {
      return; // the other half is still to come
    } else {
      this.exited = true;
      for (const listener of this.exitListeners) {
        listener(this.exit.code, this.exit.error);
      }
    }
  }

  get alive(): boolean {
    return !this.exited;
  }

  onRecord(listener: (record: AgentRecord) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onExit(listener: (code: number | null, error?: string) => void): void {
    this.exitListeners.add(listener);
  }

  send(record: object): void {
    if (this.exited) {
      throw new Error("the agent has exited");
    } else {
      this.stream.write(encodeRecord(record));
    }
  }

  /** Ends the process now (the hub's end, its stop over time). */
  kill(): void {
    if (this.exit === undefined) {
      this.process.kill("SIGKILL");
    } else {
      // ended already
    }
  }

  /** Ends the stream (the agent shuts down on EOF); SIGTERM, then SIGKILL, if it does not exit in time. */
  async stop(graceMs = 5000): Promise<void> {
    if (this.exited) {
      return;
    } else {
      const exited = new Promise<void>((resolve) => this.onExit(() => resolve()));
      this.stream.end();
      const term = setTimeout(() => this.process.kill("SIGTERM"), graceMs);
      const kill = setTimeout(() => this.process.kill("SIGKILL"), graceMs * 2);
      await exited;
      clearTimeout(term);
      clearTimeout(kill);
    }
  }
}
