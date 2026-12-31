// The agent's HAP channel to its hub: fd 3 (a socket pair the hub opens), or stdin and stdout
// (`--stdio`). Closing is a request, never a cut: the hub ends its side, the agent still writes
// its last records (the tasks it stops, its last state), then ends its own side and exits — the
// socket is half-open for that. Node would otherwise end the agent's side with the hub's: a write
// in the next microtask fails (EPIPE, an uncaught error), a later one is lost without a word.
// A failure of the channel is reported, never thrown. What the agent writes goes through its
// bounded writer (hap-output.ts): the channel is its sink, with the socket's own drain.

import { writeSync } from "node:fs";
import { Socket } from "node:net";
import { streamSink, type Sink } from "#protocol/bounded-writer.ts";

export type Channel = {
  /** What the hub writes. */
  readonly input: NodeJS.ReadableStream;
  /** Lines to the hub: whether the socket takes more at once, and its drain. */
  readonly sink: Sink;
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
      sink: streamSink(process.stdout),
      close: () => new Promise((resolve) => process.stdout.write("", () => resolve())),
    };
  } else {
    const socket = new Socket({ fd: 3, readable: true, writable: true, allowHalfOpen: true });
    socket.on("error", (error) => stderrNow(`[harness-agent] the HAP channel failed: ${error.message}`));
    return {
      input: socket,
      sink: {
        write: (line) => {
          if (socket.writable) {
            return socket.write(line);
          } else {
            stderrNow(`[harness-agent] a record after the HAP channel closed was not sent: ${line.slice(0, 200)}`);
            return true; // nothing waits for a channel that is gone
          }
        },
        // drained, or closed: what waits is let go either way (written, or told on stderr as not sent)
        onceDrained: (listener) => {
          let told = false;
          const once = (): void => {
            if (!told) {
              told = true;
              socket.off("drain", once);
              socket.off("close", once);
              listener();
            } else {
              // the other of the two came first
            }
          };
          socket.once("drain", once);
          socket.once("close", once);
        },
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
