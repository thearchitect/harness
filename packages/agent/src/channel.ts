// The agent's HAP channel to its hub: fd 3 (a socket pair the hub opens), or stdin and stdout
// (`--stdio`). Closing is a request, never a cut: the hub ends its side, the agent still writes
// its last records (the tasks it stops, its last state), then ends its own side and exits — the
// socket is half-open for that. Node would otherwise end the agent's side with the hub's: a write
// in the next microtask fails (EPIPE, an uncaught error), a later one is lost without a word.
// A failure of the channel is reported, never thrown.

import { writeSync } from "node:fs";
import { Socket } from "node:net";

export type Channel = {
  /** What the hub writes. */
  readonly input: NodeJS.ReadableStream;
  /** One line to the hub. */
  write(line: string): void;
  /** Ends the agent's side once everything written has gone out. */
  close(): Promise<void>;
};

/** A line on the agent's stderr at once: it reaches the hub's log even when the process exits next. */
export function stderrNow(text: string): void {
  writeSync(2, text.endsWith("\n") ? text : `${text}\n`);
}

export function openChannel(stdio: boolean): Channel {
  if (stdio) {
    return {
      input: process.stdin,
      write: (line) => void process.stdout.write(line),
      close: () => new Promise((resolve) => process.stdout.write("", () => resolve())),
    };
  } else {
    const socket = new Socket({ fd: 3, readable: true, writable: true, allowHalfOpen: true });
    socket.on("error", (error) => stderrNow(`[harness-agent] the HAP channel failed: ${error.message}`));
    return {
      input: socket,
      write: (line) => {
        if (socket.writable) {
          socket.write(line);
        } else {
          stderrNow(`[harness-agent] a record after the HAP channel closed was not sent: ${line.slice(0, 200)}`);
        }
      },
      close: () =>
        new Promise((resolve) => {
          if (socket.destroyed || socket.writableFinished) {
            resolve();
          } else {
            socket.once("close", () => resolve());
            socket.end(() => resolve());
          }
        }),
    };
  }
}
