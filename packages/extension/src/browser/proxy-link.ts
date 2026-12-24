/**
 * harness - the host's side of the machine's browser's own proxy (hub/browser-proxy-main.ts), which runs
 * beside the browser under its holder (holder.ts) and outlives the hub. Before a holder starts, the
 * proxy's ports (the browser's launch flag names the first) and its command are written into the
 * run directory; the holder runs it, and again after it ended. While the host holds the browser it
 * stays connected to the proxy's socket (`proxy.sock`) — again whenever the proxy starts anew — and
 * gives it the hub's way at each connection and each change. A proxy of an earlier harness (its
 * command not this one's) is told to give way: the holder starts this harness's at once, on the same
 * ports.
 */

import { existsSync, readFileSync, watch } from "node:fs";
import { writeAtomic } from "#store/atomic.ts";
import { connect, createServer, type Socket } from "node:net";
import { entry } from "#protocol/app-root.ts";
import { BROWSER_PROXY_VERSION, type BrowserProxyCommand, type BrowserProxyConfig, type BrowserProxyMessage, type BrowserProxyState } from "#protocol/browsers.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import type { HolderPlace } from "./holder-place.ts";

/** How many ports the browser's proxy listens on: Chrome keeps few connections to one proxy (F8 of the plan: 148), a script of the browser spreads hosts over them. */
export const BROWSER_PROXY_PORTS = 8;

/** This harness's command of the browser's proxy (NUL-separated, as the holder reads it). */
function proxyCommand(place: HolderPlace): string {
  return [process.execPath, entry("browser-proxy"), "--dir", place.dir].map((part) => `${part}\0`).join("");
}

/** Ports of loopback free now: the browser's proxy's, kept in the run directory for the browser's life. */
async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from({ length: count }, () => {
      const server = createServer();
      return new Promise<ReturnType<typeof createServer>>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve(server));
      });
    }),
  );
  const ports = servers.map((server) => (server.address() as { port: number }).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

/** The proxy's ports and command, written before a holder starts; the browser's launch flag's address. */
export async function prepareBrowserProxy(place: HolderPlace): Promise<string> {
  const ports = await freePorts(BROWSER_PROXY_PORTS);
  writeAtomic(place.ports, `${ports.join("\n")}\n`);
  writeAtomic(place.proxyCommand, proxyCommand(place));
  return `http://127.0.0.1:${ports[0]}`;
}

/** The ports the browser's proxy listens on (the run directory's). */
export function browserProxyPorts(place: HolderPlace): number[] {
  try {
    return readFileSync(place.ports, "utf8")
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((port) => Number.isInteger(port) && port > 0);
  } catch {
    return [];
  }
}

export class BrowserProxyLink {
  private readonly place: HolderPlace;
  private readonly log: (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;
  private readonly changed: (state: BrowserProxyState | undefined) => void;
  private config: BrowserProxyConfig;
  private socket: Socket | undefined;
  private connecting = false;
  private closed = false;
  /** An earlier harness's proxy runs: the first one that takes this link as its client is told to give way. */
  private giveWay: boolean;
  private readonly watcher: ReturnType<typeof watch> | undefined;
  /** The proxy's last word of its state; undefined: none connected. */
  state: BrowserProxyState | undefined;

  constructor(options: { place: HolderPlace; config: BrowserProxyConfig; log: BrowserProxyLink["log"]; changed: BrowserProxyLink["changed"] }) {
    this.place = options.place;
    this.config = options.config;
    this.log = options.log;
    this.changed = options.changed;
    // a proxy of an earlier harness gives way to this one's, on the same ports
    const own = proxyCommand(this.place);
    const written = existsSync(this.place.proxyCommand) ? readFileSync(this.place.proxyCommand, "utf8") : undefined;
    const replace = existsSync(this.place.dir) && written !== own;
    this.giveWay = replace;
    if (replace) {
      writeAtomic(this.place.proxyCommand, own);
      this.log("info", "browser_proxy_replaced", {});
    } else {
      // this harness's already
    }
    // the proxy's socket comes again whenever the holder starts it anew
    this.watcher = existsSync(this.place.dir) ? watch(this.place.dir, () => this.connect()) : undefined;
    this.connect();
  }

  /** The hub's way from now on: given to the proxy now, and at each of its new starts. */
  configure(config: BrowserProxyConfig): void {
    if (JSON.stringify(config) !== JSON.stringify(this.config)) {
      this.config = config;
      this.send({ config });
    } else {
      // the same way
    }
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.socket?.end();
    this.socket = undefined;
  }

  private send(command: BrowserProxyCommand): void {
    this.socket?.write(encodeRecord(command));
  }

  private connect(): void {
    const socketPath = `${this.place.dir}/proxy.sock`;
    if (this.closed || this.socket !== undefined || this.connecting || !existsSync(socketPath)) {
      return; // connected, on its way, or no proxy listens yet
    } else {
      this.connecting = true;
      const socket = connect(socketPath);
      socket.once("connect", () => {
        this.connecting = false;
        this.socket = socket;
      });
      const decoder = new LineDecoder();
      socket.on("data", (chunk: Buffer) => {
        for (const line of decoder.push(chunk)) {
          const decoded = decodeRecord(line);
          const message = decoded.ok ? (decoded.record as BrowserProxyMessage) : undefined;
          if (message === undefined) {
            this.log("warn", "browser_proxy_malformed", {});
          } else if ("hello" in message) {
            // taken as its one client (another it closes at once, unheard): now it is told
            if (message.hello.version !== BROWSER_PROXY_VERSION) {
              this.log("warn", "browser_proxy_version", { version: message.hello.version, ours: BROWSER_PROXY_VERSION });
            } else {
              // this harness's
            }
            if (this.giveWay) {
              this.giveWay = false;
              socket.write(encodeRecord({ exit: true } satisfies BrowserProxyCommand));
            } else {
              this.send({ config: this.config });
            }
          } else {
            this.state = message.state;
            this.changed(this.state);
          }
        }
      });
      socket.on("error", () => undefined); // its end follows
      socket.on("close", () => {
        this.connecting = false;
        if (this.socket === socket) {
          this.socket = undefined;
          this.state = undefined;
          this.changed(undefined);
          this.connect(); // a new one may be there already
        } else {
          // never connected (a socket left by a proxy that ended): the next one's socket is watched for
        }
      });
    }
  }
}
