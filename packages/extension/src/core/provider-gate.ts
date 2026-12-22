// The agent's one way out: the hub's gateway (hub/provider-proxy.ts), which dials as the providers'
// proxy says — straight while it is off. Every connection of the agent process but loopback's goes
// there, whoever opens it (a provider, an extension, a login), and with the proxy on none can go past
// it: closed by construction, not by a list of who connects.
//
//   its environment   names the gateway as the proxy, so a program the agent starts inherits it:
//                     magic-context's own pi processes, `claude`, whatever an extension runs;
//   its clients       fetch and WebSocket (undici's global dispatcher), node:http and node:https
//                     (their global agents), Bedrock's SDK and Google's (they read the environment);
//   its sockets       net.Socket's connect, under every client Node has: with the proxy on, a
//                     connection to anything that does not go direct (protocol/direct-hosts.ts) is
//                     refused, and one open from before is closed.
//
// What the operator's commands, tasks, language servers and MCP servers do is theirs: they get the
// environment as the system gave it (operatorEnv). A program that ignores the proxy its environment
// names is past this: a process can guard its own sockets, not its children's.

import http from "node:http";
import https from "node:https";
import net from "node:net";
import { StdioTransport } from "@earendil-works/pi-mcp";
import { EnvHttpProxyAgent, install, setGlobalDispatcher } from "undici";
import { goesDirect } from "#protocol/direct-hosts.ts";
import { gateEnvironment, PROVIDER_GATE_ENV, PROVIDER_GATE_POLICY_ENV, THROUGH_GATE_ENV, type ProviderGatePolicy } from "#protocol/provider-gate.ts";

/** The first connection through a themakers proxy after it idled waits for its container: seconds. */
const CONNECT_TIMEOUT_MS = 30_000;

/** What the operator's programs get as the system gave it. */
const PROXY_VARIABLES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy", "NODE_USE_ENV_PROXY"];

/** The system's own values of PROXY_VARIABLES, once the gateway took their place. */
let system: Record<string, string | undefined> | undefined;

/** The environment of the operator's programs: the agent's, its proxy the system's. */
export function operatorEnv(): Record<string, string | undefined> {
  if (system === undefined) {
    return { ...process.env }; // no gateway: the environment is the system's
  } else {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const name of PROXY_VARIABLES) {
      if (system[name] !== undefined) {
        env[name] = system[name];
      } else {
        delete env[name];
      }
    }
    return env;
  }
}

/** Where a socket's connect goes: its host; undefined: a unix socket. Its arguments as Node takes them. */
function hostOf(args: unknown[]): string | undefined {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (typeof first === "object" && first !== null) {
    const options = first as { path?: string | null; host?: string };
    return options.path !== undefined && options.path !== null ? undefined : (options.host ?? "localhost");
  } else if (typeof first === "string" && Number.isNaN(Number(first))) {
    return undefined; // a path
  } else {
    return typeof args[1] === "string" ? args[1] : "localhost";
  }
}

/** The guard on the process's sockets (one per process, under every client). */
class SocketGuard {
  private policy: ProviderGatePolicy;
  private readonly open = new Map<net.Socket, string>();
  /** Told of each refusal (the agent's log). */
  refused: (host: string) => void = () => undefined;

  constructor(policy: ProviderGatePolicy) {
    this.policy = policy;
    const guard = this;
    const connect = net.Socket.prototype.connect as (this: net.Socket, ...args: unknown[]) => net.Socket;
    net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]): net.Socket {
      const host = hostOf(args);
      if (host === undefined || guard.lets(host)) {
        if (host !== undefined) {
          guard.open.set(this, host);
          this.once("close", () => guard.open.delete(this));
        } else {
          // a unix socket: of this machine whatever the policy
        }
        return connect.apply(this, args);
      } else {
        guard.refused(host);
        // as a connection that failed: the client's own error path
        process.nextTick(() => this.destroy(new Error(`${host}: a connection past the providers' proxy is refused while it is on; to let it go direct: harness hub proxy direct add ${host}`)));
        return this;
      }
    } as typeof net.Socket.prototype.connect;
  }

  private lets(host: string): boolean {
    return !this.policy.proxy || goesDirect(host, this.policy.direct);
  }

  apply(policy: ProviderGatePolicy): void {
    this.policy = policy;
    for (const [socket, host] of [...this.open].filter(([, host]) => !this.lets(host))) {
      socket.destroy(new Error(`${host}: closed, the providers' proxy is on`));
    }
  }
}

let guard: SocketGuard | undefined;

/** Applies a change of the hub's policy: connections it no longer lets are closed before this returns. */
export function applyGatePolicy(policy: ProviderGatePolicy): void {
  guard?.apply(policy);
}

/** Tells `told` of every connection refused from now on. */
export function onGateRefusal(told: (host: string) => void): void {
  if (guard !== undefined) {
    guard.refused = told;
  } else {
    // no gateway: nothing is refused
  }
}

/** The policy the hub started the agent with; none, or one that does not read: the strict one. */
function startPolicy(given: string | undefined): ProviderGatePolicy {
  return given !== undefined ? (JSON.parse(given) as ProviderGatePolicy) : { proxy: true, direct: [] };
}

/**
 * The MCP servers pi starts are the operator's programs, given their environment; one of the bundle's
 * that works for the model in the world (Lightpanda) keeps the gateway. pi starts them itself, with
 * the whole of the agent's environment: so at their transport.
 */
function giveMcpServersTheirEnvironment(address: string): void {
  const start = StdioTransport.prototype.start;
  StdioTransport.prototype.start = function (this: StdioTransport): Promise<void> {
    const transport = this as unknown as { options: { env?: Record<string, string>; inheritEnv?: boolean } };
    const own = transport.options.env ?? {};
    const through = own[THROUGH_GATE_ENV] !== undefined ? gateEnvironment(address) : {};
    transport.options = { ...transport.options, inheritEnv: false, env: { ...(operatorEnv() as Record<string, string>), ...own, ...through } };
    return start.call(this);
  };
}

/**
 * Takes the gateway out of the environment it came in and makes it the process's way out. Called
 * first, before anything connects. Without a gateway (an agent started by hand) everything goes as
 * the environment says.
 */
export function installProviderGate(env: NodeJS.ProcessEnv = process.env): void {
  const address = env[PROVIDER_GATE_ENV];
  const policy = env[PROVIDER_GATE_POLICY_ENV];
  delete env[PROVIDER_GATE_ENV];
  delete env[PROVIDER_GATE_POLICY_ENV];
  if (address === undefined || address === "") {
    return; // no hub's gateway
  } else {
    guard = new SocketGuard(startPolicy(policy));

    system = Object.fromEntries(PROXY_VARIABLES.map((name) => [name, env[name]]));
    for (const name of PROXY_VARIABLES) {
      delete env[name];
    }
    const through = gateEnvironment(address);
    Object.assign(env, through);

    setGlobalDispatcher(new EnvHttpProxyAgent({ httpProxy: address, httpsProxy: address, noProxy: through.NO_PROXY, proxyTunnel: true, connect: { timeout: CONNECT_TIMEOUT_MS } }));
    install(); // undici's own fetch and WebSocket, as pi does: one implementation with the dispatcher
    // Node's own agents, with their defaults
    http.globalAgent = new http.Agent({ keepAlive: true, scheduling: "lifo", timeout: 5000, proxyEnv: through });
    https.globalAgent = new https.Agent({ keepAlive: true, scheduling: "lifo", timeout: 5000, proxyEnv: through });
    giveMcpServersTheirEnvironment(address);
  }
}
