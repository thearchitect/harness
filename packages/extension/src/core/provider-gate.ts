// The agent's way to its model providers (docs/operations/proxy.md): everything the agent's own
// process connects to but loopback goes through its hub's gateway (hub/provider-proxy.ts), which
// dials straight or through the proxy the hub is set to — so a provider is never reached past it,
// whatever the mode, and a change of mode needs no agent to start again.
//
// How each of pi-ai's ways out takes it (PROVIDER_TRANSPORTS, one row per API pi knows: an API
// added by an update of pi fails the build until its row says how it goes):
//   process      fetch and WebSocket of the process: undici's global dispatcher, set here;
//   aws-sdk      Bedrock's SDK (its own HTTP handler): given the gateway as its proxy, per request;
//   claude-cli   the `claude` process (the claude-code provider): the gateway in its HTTPS_PROXY.
// What the agent's commands, tasks, MCP servers of their own and browser do is theirs: their
// environment is not touched (the gateway's address leaves this process's at once).

import type { KnownApi } from "@earendil-works/pi-ai";
import { setBedrockProviderLoader } from "@earendil-works/pi-ai/api/bedrock-converse-stream.lazy";
import { EnvHttpProxyAgent, install, setGlobalDispatcher } from "undici";
import { PROVIDER_GATE_ENV } from "#protocol/provider-gate.ts";

export const PROVIDER_TRANSPORTS: Record<KnownApi, "process" | "aws-sdk"> = {
  "openai-completions": "process",
  "mistral-conversations": "process",
  "openai-responses": "process",
  "azure-openai-responses": "process",
  "openai-codex-responses": "process",
  "anthropic-messages": "process",
  "bedrock-converse-stream": "aws-sdk",
  "google-generative-ai": "process",
  "google-vertex": "process",
  "google-interactions": "process",
  "pi-messages": "process",
};

/** Loopback: never through the gateway (a local model, the hub's own endpoints, the bridge of Claude). */
export const LOOPBACK = "localhost,127.0.0.1,::1,[::1]";

/** The first connection through a themakers proxy after it idled waits for its container: seconds. */
const CONNECT_TIMEOUT_MS = 30_000;

let gate: string | undefined;

/**
 * Takes the gateway's address out of the environment and sends the process's connections through
 * it: fetch and WebSocket (undici's global dispatcher, and undici's own fetch installed so the two
 * are one implementation, as pi does), Bedrock's SDK. Called first, before a provider loads.
 * Without a gateway (an agent started by hand) everything goes straight, as before.
 */
export function installProviderGate(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const address = env[PROVIDER_GATE_ENV];
  delete env[PROVIDER_GATE_ENV];
  if (address === undefined || address === "") {
    return undefined; // no hub's gateway: straight
  } else {
    gate = address;
    setGlobalDispatcher(new EnvHttpProxyAgent({ httpProxy: address, httpsProxy: address, noProxy: LOOPBACK, proxyTunnel: true, connect: { timeout: CONNECT_TIMEOUT_MS } }));
    install();
    // Bedrock's SDK takes a proxy from its request's environment (pi-ai: resolveHttpProxyUrlForTarget)
    setBedrockProviderLoader(async () => {
      const bedrock = await import("@earendil-works/pi-ai/api/bedrock-converse-stream");
      const through = <O extends { env?: Record<string, string | undefined> } | undefined>(options: O): O & { env: Record<string, string | undefined> } => ({
        ...(options as O),
        env: { ...options?.env, HTTPS_PROXY: address, HTTP_PROXY: address, NO_PROXY: LOOPBACK },
      });
      return {
        ...bedrock,
        stream: (model: Parameters<typeof bedrock.stream>[0], context: Parameters<typeof bedrock.stream>[1], options?: Parameters<typeof bedrock.stream>[2]) => bedrock.stream(model, context, through(options)),
        streamSimple: (model: Parameters<typeof bedrock.streamSimple>[0], context: Parameters<typeof bedrock.streamSimple>[1], options?: Parameters<typeof bedrock.streamSimple>[2]) =>
          bedrock.streamSimple(model, context, through(options)),
      };
    });
    return address;
  }
}

/** The gateway as a child of the agent that is a provider (claude-code's `claude`) is given it; none without one. */
export function providerGateEnv(): Record<string, string> {
  return gate !== undefined ? { HTTPS_PROXY: gate, HTTP_PROXY: gate, https_proxy: gate, http_proxy: gate, NO_PROXY: LOOPBACK, no_proxy: LOOPBACK } : {};
}
