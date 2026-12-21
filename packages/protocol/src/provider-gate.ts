// The agents' way to their model providers (docs/operations/proxy.md): the hub's gateway
// (hub/provider-proxy.ts) and how its parts find each other.

/** The gateway's address with the hub's credentials, given to an agent (which takes it out of its environment). */
export const PROVIDER_GATE_ENV = "HARNESS_PROVIDER_GATE";

/** A themakers proxy's token for the hub, from its environment or its tokenFile (a dotenv line); never passed on. */
export const PROVIDER_PROXY_TOKEN_ENV = "HARNESS_PROVIDER_PROXY_TOKEN";
