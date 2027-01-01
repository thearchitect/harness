// The stores of the commands' output this agent reads and writes (store/command-output.ts): its own
// session's, which it alone writes — opened at its first command, its lines older than
// `commands.logRetentionDays` removed then, kept open as long as the process lives (a reload keeps
// it: the session and its id stay) — and another session's, opened read-only for one read.

import { commandOutputPath, CommandOutputReader, CommandOutputWriter } from "#store/command-output.ts";
import type { Logger } from "#protocol/log.ts";

const DAY_MS = 24 * 3600 * 1000;

export type OutputStoresOptions = {
  /** `~/.harness/log/commands`. */
  dir: string;
  log: Logger;
  /** The days lines are kept (`commands.logRetentionDays`), read at the opening. */
  retentionDays: () => number;
  now?: () => number;
};

export class OutputStores {
  private readonly options: OutputStoresOptions;
  private session: string | undefined;
  private writer: CommandOutputWriter | undefined;

  constructor(options: OutputStoresOptions) {
    this.options = options;
  }

  /** The session this agent serves (its `session_start`): the one it writes. */
  attach(sessionId: string): void {
    if (this.session !== undefined && this.session !== sessionId) {
      this.writer?.close();
      this.writer = undefined;
    } else {
      // the same session (a reload), or the first
    }
    this.session = sessionId;
  }

  /** The session this agent writes; it has started. */
  get sessionId(): string {
    if (this.session === undefined) {
      throw new Error("no session started in this agent yet");
    } else {
      return this.session;
    }
  }

  /** This session's output, to write and to read. */
  own(): CommandOutputWriter {
    if (this.writer === undefined) {
      const now = (this.options.now ?? Date.now)();
      this.writer = CommandOutputWriter.open(commandOutputPath(this.options.dir, this.sessionId), {
        log: this.options.log,
        keepAfter: now - this.options.retentionDays() * DAY_MS,
        now: this.options.now ?? Date.now,
      });
      return this.writer;
    } else {
      return this.writer;
    }
  }

  /** The days lines are kept. */
  retentionDays(): number {
    return this.options.retentionDays();
  }

  /**
   * A session's output to read: this session's through its writer, another's opened read-only
   * (undefined when it has none); `close` when the read is done (this session's stays open).
   */
  open(sessionId: string): { reader: CommandOutputReader | undefined; close(): void } {
    if (sessionId === this.session) {
      return { reader: this.own(), close: () => undefined };
    } else {
      const reader = CommandOutputReader.openReadOnly(commandOutputPath(this.options.dir, sessionId));
      return { reader, close: () => reader?.close() };
    }
  }

  close(): void {
    this.writer?.close();
    this.writer = undefined;
  }
}
