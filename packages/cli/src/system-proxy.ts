// The window's and the hub's own requests (update checks, pairing with another machine's hub) go
// through the system's proxy, as everything of harness does (protocol/system-proxy.ts): one
// dispatcher for undici's fetch, which picks the way of each origin by the same reading the hub's
// gateway uses — straight, an HTTP proxy (undici's ProxyAgent), or SOCKS5 (the gateway's own dial,
// TLS on top for https). Installed once, first, when a process of the
// command line starts; without a system proxy nothing is installed and fetch stays Node's own.
// (The agents have their own dispatcher: the hub's gateway, extension/core/provider-gate.ts.)

import type { Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { Agent, Dispatcher, install, ProxyAgent, setGlobalDispatcher } from "undici";
import { dialSocks5 } from "#hub/provider-proxy.ts";
import { proxyFor, shownProxyUrl, systemProxy, systemProxyKind, type SystemProxy } from "#protocol/system-proxy.ts";

/** An agent whose connections go through a SOCKS5 proxy; TLS to the target on top for https. */
function socks5Agent(proxy: URL): Agent {
  return new Agent({
    connect: (options, callback) => {
      const https = options.protocol === "https:";
      const port = options.port !== "" && options.port !== undefined ? Number(options.port) : https ? 443 : 80;
      dialSocks5(proxy, options.hostname, port).then(
        (stream) => {
          if (https) {
            const secure = tlsConnect({ socket: stream as Socket, servername: options.servername ?? options.hostname, ALPNProtocols: ["http/1.1"] });
            secure.once("secureConnect", () => callback(null, secure));
            secure.once("error", (error) => callback(error, null));
          } else {
            callback(null, stream as Socket);
          }
        },
        (error: Error) => callback(error, null),
      );
    },
  });
}

/** Picks, for each request, the dispatcher of its origin's way; one of each, made on first use. */
class SystemProxyDispatcher extends Dispatcher {
  private readonly system: SystemProxy;
  private readonly straight = new Agent();
  private readonly proxies = new Map<string, Dispatcher>();

  constructor(system: SystemProxy) {
    super();
    this.system = system;
  }

  override dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    const origin = new URL(String(options.origin));
    const port = origin.port !== "" ? Number(origin.port) : origin.protocol === "https:" ? 443 : 80;
    return this.dispatcherFor(proxyFor(this.system, origin.hostname, port)).dispatch(options, handler);
  }

  override async close(): Promise<void> {
    await Promise.all([this.straight.close(), ...[...this.proxies.values()].map((proxy) => proxy.close())]);
  }

  override async destroy(): Promise<void> {
    await Promise.all([this.straight.destroy(), ...[...this.proxies.values()].map((proxy) => proxy.destroy())]);
  }

  private dispatcherFor(proxy: URL | undefined): Dispatcher {
    if (proxy === undefined) {
      return this.straight;
    } else {
      const key = proxy.toString();
      const known = this.proxies.get(key);
      if (known !== undefined) {
        return known;
      } else {
        const kind = systemProxyKind(proxy);
        const made = ((): Dispatcher => {
          switch (kind) {
            case "http":
              return new ProxyAgent({ uri: key, proxyTunnel: true });
            case "socks5":
              return socks5Agent(proxy);
            case undefined:
              // never straight past a proxy the system meant: its requests fail, saying why
              throw new Error(`the system's proxy is not one harness dials: ${shownProxyUrl(key)} (http://, socks5://)`);
            default:
              throw new Error(`unknown proxy kind: ${JSON.stringify(kind satisfies never)}`);
          }
        })();
        this.proxies.set(key, made);
        return made;
      }
    }
  }
}

/** The dispatcher of an environment's system proxy; undefined when it names none. */
export function systemProxyDispatcher(env: NodeJS.ProcessEnv): Dispatcher | undefined {
  const system = systemProxy(env);
  return system !== undefined ? new SystemProxyDispatcher(system) : undefined;
}

/** Sends this process's fetch through the system's proxy of its environment; nothing when it names none. */
export function installSystemProxy(env: NodeJS.ProcessEnv = process.env): void {
  const dispatcher = systemProxyDispatcher(env);
  if (dispatcher === undefined) {
    return; // no system proxy: Node's fetch, straight
  } else {
    setGlobalDispatcher(dispatcher);
    install();
  }
}
