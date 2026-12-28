// The agents' way to their model providers (docs/operations/proxy.md): the hub's gateway
// (proxy/gateway.ts) and how its parts find each other.

/** The gateway's address with the hub's credentials, given to an agent (which takes it out of its environment). */
export const PROVIDER_GATE_ENV = "HARNESS_PROVIDER_GATE";

/** The policy an agent starts with (ProviderGatePolicy as JSON); a change comes as `harness_provider_gate`. */
export const PROVIDER_GATE_POLICY_ENV = "HARNESS_PROVIDER_GATE_POLICY";

/**
 * What the agent's own connections past the gateway may do: any while the providers' proxy is off;
 * with it on (`proxy`), only to what goes direct (direct-hosts.ts, with this list).
 */
export type ProviderGatePolicy = { proxy: boolean; direct: string[] };

/** A child of harness that keeps the gateway in its environment, marked in its MCP configuration (extension/deps.ts). */
export const THROUGH_GATE_ENV = "HARNESS_THROUGH_GATE";

/**
 * Loopback: never through the gateway (a local model, the hub's own endpoints, the bridge of
 * Claude). Everything else goes to it, private networks too: it knows what goes direct.
 */
const LOOPBACK = "localhost,127.0.0.1,::1,[::1]";

/** The gateway as the environment of a process names a proxy, in both spellings programs read; Node's own clients read it with NODE_USE_ENV_PROXY. */
export function gateEnvironment(address: string): Record<string, string> {
  return { HTTPS_PROXY: address, HTTP_PROXY: address, NO_PROXY: LOOPBACK, https_proxy: address, http_proxy: address, no_proxy: LOOPBACK, NODE_USE_ENV_PROXY: "1" };
}

/**
 * The providers' proxy the system sets for a hub: its whole address, credentials inside — from the
 * hub's environment, or a line of the configuration's dotenv `file`. Never passed on.
 */
export const PROVIDER_PROXY_ENV = "HARNESS_PROVIDER_PROXY";

/** An address with a token as its user (a themakers proxy's), unless it has credentials already. */
export function withToken(url: string, token: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\/[^@/]*@/i.test(url) ? url : url.replace(/^([a-z][a-z0-9+.-]*:\/\/)/i, `$1${encodeURIComponent(token)}@`);
}

/** Whether a proxy's address carries credentials (a user, a password, a themakers proxy's token). */
export function hasCredentials(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.username !== "" || parsed.password !== "";
  } catch {
    return /\/\/[^@/]*@/.test(url);
  }
}
