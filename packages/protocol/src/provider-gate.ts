// The agents' way to their model providers (docs/operations/proxy.md): the hub's gateway
// (hub/provider-proxy.ts) and how its parts find each other.

/** The gateway's address with the hub's credentials, given to an agent (which takes it out of its environment). */
export const PROVIDER_GATE_ENV = "HARNESS_PROVIDER_GATE";

/**
 * The providers' proxy the system sets for a hub: its whole address, credentials inside — from the
 * hub's environment, or a line of the configuration's dotenv `file`. Never passed on.
 */
export const PROVIDER_PROXY_ENV = "HARNESS_PROVIDER_PROXY";

/** Whether a proxy's address carries credentials (a user, a password, a themakers proxy's token). */
export function hasCredentials(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.username !== "" || parsed.password !== "";
  } catch {
    return /\/\/[^@/]*@/.test(url);
  }
}
