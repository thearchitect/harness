// The hub's side of the machine's browser: its browser host (extension/browser/host.ts) as a child
// process, started at the first request and again after it ended; requests in, answers back by id,
// its log records into the hub's log (source `browser`), its raw output into a file a day
// (log/browser-host/<day>.stderr, removed after `log.retentionDays`: log-retention.ts). The host
// stops with the hub, and its browsers with it.

import { spawn, type ChildProcess } from "node:child_process";
import type { Duplex } from "node:stream";
import { entry } from "#protocol/app-root.ts";
import type { BrowserProxies, BrowserRunning, HostRecord, HostRequest, SentItem } from "#protocol/browsers.ts";
import { HarnessError } from "#protocol/errors.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import type { LogRecord } from "#protocol/log.ts";
import { DayFile } from "./log-files.ts";
import type { TelemetryEvent } from "./telemetry.ts";

/** The host of this checkout or bundle. */
export function defaultHostCommand(): string[] {
  return [process.execPath, entry("browser-host")];
}

type Running = { process: ChildProcess; stream: Duplex; pending: Map<number, { resolve: (data: unknown) => void; reject: (error: Error) => void }> };

export class Browsers {
  private readonly options: {
    command: string[];
    env: Record<string, string | undefined>;
    /** The directory of its output's files, one a day. */
    logDir: string;
    log: (event: TelemetryEvent) => void;
    /** The host's own log records (source `browser`). */
    put: (record: LogRecord) => void;
    /** The gateway as the browsers opened now reach it. */
    proxies: () => Promise<BrowserProxies>;
    /** The machine's browser opened, or ended (`current`). */
    changed: () => void;
    /** The operator's choice in the browser's extension's window. */
    chosen: (choice: { browser?: boolean; webrtc?: boolean }) => void;
    /** What the operator sent from the browser to a session. */
    sent: (items: SentItem[]) => void;
  };
  /** The machine's browser as it runs now; undefined: it does not. */
  current: BrowserRunning | undefined;
  private running: Running | undefined;
  private counter = 0;

  constructor(options: Browsers["options"]) {
    this.options = options;
  }

  /** One request to the host, started when it is not running. */
  async request(request: HostRequest): Promise<unknown> {
    const proxies = await this.options.proxies();
    const running = this.running ?? this.start();
    this.counter += 1;
    const id = this.counter;
    return new Promise((resolve, reject) => {
      running.pending.set(id, { resolve, reject });
      running.stream.write(encodeRecord({ id, request, proxies }));
    });
  }

  /** A request only for a running host (one that is not running has nothing to do with it). */
  async ifRunning(request: HostRequest): Promise<void> {
    if (this.running !== undefined) {
      await this.request(request);
    } else {
      // not running: nothing of it to change
    }
  }

  /** Ends the host now (the hub's end, its stop over time): its browsers end with its pipes. */
  kill(): void {
    this.running?.process.kill("SIGKILL");
  }

  /** Stops the host (its browsers close) and waits for its exit. */
  async stop(): Promise<void> {
    const running = this.running;
    if (running === undefined) {
      return; // not running
    } else {
      // closed, not just exited: its last records (the browser's end) read from its pipes first
      const exited = new Promise<void>((resolve) => running.process.once("close", () => resolve()));
      running.stream.end();
      await exited;
    }
  }

  private start(): Running {
    const log = new DayFile(this.options.logDir, "stderr");
    const [executable, ...args] = this.options.command;
    if (executable === undefined) {
      throw new HarnessError("internal", "the browser host's command is empty");
    } else {
      const child = spawn(executable, args, { env: this.options.env, stdio: ["ignore", "pipe", "pipe", "pipe"] });
      child.stdout?.on("data", (chunk: Buffer) => log.write(chunk));
      child.stderr?.on("data", (chunk: Buffer) => log.write(chunk));
      // its output read to its end, the day's file closes
      child.on("close", () => log.close());
      const stream = child.stdio[3] as Duplex;
      const running: Running = { process: child, stream, pending: new Map() };
      const decoder = new LineDecoder();
      stream.on("data", (chunk: Buffer) => {
        for (const line of decoder.push(chunk)) {
          const decoded = decodeRecord(line);
          const record = decoded.ok ? (decoded.record as HostRecord) : undefined;
          if (record === undefined) {
            log.write(`[hub] malformed record from the browser host\n`);
          } else if ("log" in record) {
            this.options.put(record.log);
          } else if ("browser" in record) {
            this.current = record.browser ?? undefined;
            this.options.changed();
          } else if ("sent" in record) {
            this.options.sent(record.sent);
          } else if ("extension" in record) {
            if (record.extension.kind === "set") {
              this.options.chosen({
                ...(record.extension.browser !== undefined ? { browser: record.extension.browser } : {}),
                ...(record.extension.webrtc !== undefined ? { webrtc: record.extension.webrtc } : {}),
              });
            } else {
              log.write(`[hub] a message of the extension the host keeps: ${record.extension.kind}\n`);
            }
          } else {
            const waiting = running.pending.get(record.id);
            running.pending.delete(record.id);
            if (waiting === undefined) {
              log.write(`[hub] an answer to no request: ${record.id}\n`);
            } else if (record.ok) {
              waiting.resolve(record.data);
            } else {
              waiting.reject(new HarnessError("invalid_record", record.error));
            }
          }
        }
      });
      stream.on("error", (error) => log.write(`[hub] the browser host's stream failed: ${error.message}\n`));
      child.on("exit", (code) => {
        this.options.log({ event: "browser_host_exit", code });
        if (this.running === running) {
          this.running = undefined;
          this.current = undefined; // its browsers end with it
          this.options.changed();
        } else {
          // replaced meanwhile
        }
        for (const waiting of running.pending.values()) {
          waiting.reject(new HarnessError("internal", `the browser host ended (exit ${String(code)}); its log: ${log.path()}`));
        }
        running.pending.clear();
      });
      this.options.log({ event: "browser_host_start", pid: child.pid });
      this.running = running;
      return running;
    }
  }
}
