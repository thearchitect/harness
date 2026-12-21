// The system's proxy (docs/operations/proxy.md, "The system's proxy"): the standard variables of a
// process's environment — HTTPS_PROXY, HTTP_PROXY, ALL_PROXY, NO_PROXY, in lower or upper case, as
// curl, git and Claude Code read them. One reading for all of harness: the hub's gateway dials a
// provider through it when the providers' proxy is off (hub/provider-proxy.ts), and the hub's and
// the window's own requests go through it (cli/system-proxy.ts). Loopback is never proxied.

/** One entry of NO_PROXY: a host and its subdomains, or every host (`*`); a port when it names one. */
type Bypass = { host: string; port?: number } | { all: true };

/** The proxies the environment names, each a URL; `noProxy` the hosts reached straight. */
export type SystemProxy = { https?: URL; http?: URL; noProxy: Bypass[] };

/** The kinds of proxy harness dials: an HTTP proxy by CONNECT, or SOCKS5 (its names resolved by the proxy). */
export type SystemProxyKind = "http" | "socks5";

/** A variable as curl reads it: the lower-case name first, then the upper-case one; an empty one is unset. */
function variable(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  return [env[name.toLowerCase()], env[name.toUpperCase()]].map((value) => value?.trim()).find((value) => value !== undefined && value !== "");
}

/** A proxy's address as a URL; one without a scheme is an HTTP proxy, as for curl. */
function proxyUrl(name: string, value: string): URL {
  const written = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
  try {
    return new URL(written);
  } catch {
    throw new Error(`${name} is not a proxy's address: ${shownProxyUrl(written)}`);
  }
}

function bypasses(value: string | undefined): Bypass[] {
  if (value === undefined) {
    return [];
  } else {
    return value
      .split(/[\s,]+/)
      .filter((entry) => entry !== "")
      .map((entry): Bypass => {
        if (entry === "*") {
          return { all: true };
        } else {
          const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
          const plain = /^([^:]+)(?::(\d+))?$/.exec(entry);
          const match = bracketed ?? plain;
          const host = (match?.[1] ?? entry).toLowerCase().replace(/^\*?\./, "");
          const port = match?.[2] !== undefined ? Number(match[2]) : undefined;
          return port !== undefined ? { host, port } : { host };
        }
      });
  }
}

/**
 * The system's proxy of an environment; undefined when it names none. A malformed address throws,
 * naming the variable: a proxy the system meant is never silently skipped.
 */
export function systemProxy(env: Readonly<Record<string, string | undefined>>): SystemProxy | undefined {
  const all = variable(env, "all_proxy");
  const https = variable(env, "https_proxy") ?? all;
  const http = variable(env, "http_proxy") ?? all;
  if (https === undefined && http === undefined) {
    return undefined;
  } else {
    return {
      ...(https !== undefined ? { https: proxyUrl("HTTPS_PROXY", https) } : {}),
      ...(http !== undefined ? { http: proxyUrl("HTTP_PROXY", http) } : {}),
      noProxy: bypasses(variable(env, "no_proxy")),
    };
  }
}

/** Loopback: localhost, 127.0.0.0/8, ::1. */
export function isLoopback(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return name === "localhost" || name.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(name) || name === "::1";
}

/**
 * The proxy a connection to host:port goes through, or undefined: straight. Port 80 is plain HTTP
 * (HTTP_PROXY); every other port is taken for TLS (HTTPS_PROXY), as the gateway's tunnels are.
 */
export function proxyFor(system: SystemProxy | undefined, host: string, port: number): URL | undefined {
  const name = host.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (system === undefined || isLoopback(name)) {
    return undefined;
  } else if (system.noProxy.some((bypass) => "all" in bypass || ((name === bypass.host || name.endsWith(`.${bypass.host}`)) && (bypass.port === undefined || bypass.port === port)))) {
    return undefined;
  } else {
    return port === 80 ? system.http : system.https;
  }
}

/** The kind of a system proxy's address, or undefined: one harness cannot dial (its connections then fail, never go straight). */
export function systemProxyKind(proxy: URL): SystemProxyKind | undefined {
  switch (proxy.protocol) {
    case "http:":
      return "http";
    case "socks5:":
    case "socks5h:":
      return "socks5";
    default:
      return undefined;
  }
}

/** The address with its user and password left out (for the status and the log). */
export function shownProxyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url.replace(/\/\/[^@/]*@/, "//");
  }
}

/** The system's proxy as a status shows it: its HTTPS proxy (or HTTP one) without credentials. */
export function shownSystemProxy(system: SystemProxy | undefined): string | undefined {
  const proxy = system?.https ?? system?.http;
  return proxy !== undefined ? shownProxyUrl(proxy.toString()) : undefined;
}
