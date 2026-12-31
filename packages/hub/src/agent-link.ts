// One harness-agent process and its HAP stream. The hub writes requests and commands to it and
// fans its records out: responses go to the connection that asked (ids are rewritten per
// connection, so two clients' ids never collide), everything else to every attached connection.
//
// The exit is told after the last record of the agent's stream: once the process has exited and
// its stream has ended, whichever comes first (Node gives no order between the two). Stopping is
// a request: the hub ends its side of the stream, the agent writes its last records and exits.
// An end nobody asked for is a crash, told with its reason (agent-crash.ts): the agent writes its
// stdout and stderr to its log itself, so what it wrote last is there at its exit.
//
// What the hub writes to the agent goes through a bounded writer (protocol/bounded-writer.ts): of
// a whole value only the latest waits; an agent that does not take what must arrive is stopped, its
// reason told.

import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type { Duplex } from "node:stream";
import { BoundedWriter, streamSink } from "#protocol/bounded-writer.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import { hubToAgentKey } from "#protocol/hub.ts";
import { SUBAGENT_ENV, type StartedSubagent } from "#protocol/state.ts";
import { crashReason, readTail } from "./agent-crash.ts";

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
   * migration guard takes one with `pi-coding-agent` in it for a Pi harness). It names the session
   * of the agent that started it (`parent`), which its selector names.
   */
  subagent?: StartedSubagent;
  env: Record<string, string | undefined>;
  logPath: string;
};

/** How an agent ended: its code or signal, the failure that kept it from starting, and why it crashed when it did. */
export type AgentExit = { code: number | null; error?: string; crashed?: string };

export class AgentLink {
  readonly process: ChildProcess;
  private readonly stream: Duplex;
  private readonly writer: BoundedWriter<object>;
  private readonly logPath: string;
  private readonly listeners = new Set<(record: AgentRecord) => void>();
  private readonly exitListeners = new Set<(exit: AgentExit) => void>();
  private readonly overrunListeners = new Set<(bytes: number) => void>();
  private exited = false;
  /** How the process ended, once it did. */
  private exit: { code: number | null; signal: string | null; error: string | undefined } | undefined;
  /** The hub asked it to end (a stop, a kill): its end is no crash; `reason`, why the hub ended it when that is one. */
  private asked: { reason: string | undefined } | undefined;
  /** Whether the agent's stream may still bring records. */
  private streamOpen = true;

  constructor(launch: AgentLaunch) {
    mkdirSync(dirname(launch.logPath), { recursive: true });
    this.logPath = launch.logPath;
    const note = (text: string): void => this.note(text);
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
      // the agent writes its outputs to its log itself: what it wrote last (its stack, V8's last words) is there when it exits
      const log = openSync(launch.logPath, "a");
      try {
        this.process = spawn(executable, args, { cwd: launch.cwd, env, stdio: ["ignore", log, log, "pipe"] });
      } finally {
        closeSync(log);
      }
      const stream = this.process.stdio[3];
      if (stream === null || stream === undefined) {
        throw new Error("the agent has no HAP stream");
      } else {
        this.stream = stream as Duplex;
      }
      this.writer = new BoundedWriter<object>(streamSink(this.stream), {
        encode: encodeRecord,
        keyOf: (record) => hubToAgentKey(record as { type?: unknown; frame?: unknown }),
        onOverrun: (bytes) => {
          note(`[node] connection_overrun: ${bytes} bytes waited for the agent\n`);
          for (const listener of this.overrunListeners) {
            listener(bytes);
          }
          void this.stop(undefined, `connection_overrun: ${bytes} bytes waited for the agent`);
        },
      });
      const decoder = new LineDecoder();
      const deliver = (lines: string[]): void => {
        for (const line of lines) {
          const decoded = decodeRecord(line);
          if (decoded.ok) {
            for (const listener of this.listeners) {
              listener(decoded.record);
            }
          } else {
            note(`[node] malformed record from the agent: ${decoded.error}\n`);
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
        note(`[node] the agent's stream failed: ${error.message}\n`);
        ended();
      });
      // a process that never started has no stream to wait for
      this.process.on("error", (error) => {
        this.exit ??= { code: null, signal: null, error: error.message };
        ended();
        this.finish();
      });
      this.process.on("exit", (code, signal) => {
        this.exit ??= { code, signal, error: undefined };
        this.finish();
      });
    }
  }

  /** A line of the hub's own in the agent's log (after the agent's, in the same file). */
  private note(text: string): void {
    try {
      appendFileSync(this.logPath, text);
    } catch (error) {
      process.stderr.write(`[hub] the agent's log ${this.logPath} could not be written (${error instanceof Error ? error.message : String(error)}): ${text}`);
    }
  }

  /** Tells the exit once the process has ended and its stream has: after its last record; why it crashed, when it did. */
  private finish(): void {
    if (this.exited) {
      return; // told already
    } else if (this.exit === undefined || this.streamOpen) {
      return; // the other half is still to come
    } else {
      this.exited = true;
      const { code, signal, error } = this.exit;
      let crashed: string | undefined;
      if (this.asked !== undefined) {
        crashed = this.asked.reason; // the hub ended it: a crash only when it did for a reason
      } else if (error !== undefined) {
        crashed = undefined; // it never started: the failure says it
      } else {
        crashed = crashReason({ code, signal }, readTail(this.logPath));
      }
      const exit: AgentExit = { code, ...(error !== undefined ? { error } : {}), ...(crashed !== undefined ? { crashed } : {}) };
      for (const listener of this.exitListeners) {
        listener(exit);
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

  onExit(listener: (exit: AgentExit) => void): void {
    this.exitListeners.add(listener);
  }

  /** What waited for the agent passed the ceiling (bytes): it is being stopped. */
  onOverrun(listener: (bytes: number) => void): void {
    this.overrunListeners.add(listener);
  }

  send(record: object): void {
    if (this.exited) {
      throw new Error("the agent has exited");
    } else {
      this.writer.write(record);
    }
  }

  /** Ends the process now (the hub's end, its stop over time). */
  kill(): void {
    this.asked ??= { reason: undefined };
    if (this.exit === undefined) {
      this.process.kill("SIGKILL");
    } else {
      // ended already
    }
  }

  /**
   * Ends the stream once what waits for the agent is out (the agent shuts down on EOF); SIGTERM,
   * then SIGKILL, if it does not exit in time. `reason`: why the hub ends it, when its end is a
   * crash of its own (it took nothing of what must arrive).
   */
  async stop(graceMs = 5000, reason?: string): Promise<void> {
    this.asked ??= { reason };
    if (this.exited) {
      return;
    } else {
      const exited = new Promise<void>((resolve) => this.onExit(() => resolve()));
      void this.writer.flushed().then(() => this.stream.end());
      const term = setTimeout(() => this.process.kill("SIGTERM"), graceMs);
      const kill = setTimeout(() => this.process.kill("SIGKILL"), graceMs * 2);
      await exited;
      clearTimeout(term);
      clearTimeout(kill);
    }
  }
}
