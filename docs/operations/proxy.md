# The providers' proxy

A hub can send its agents' traffic to their model providers through a proxy: a SOCKS5 or HTTP
proxy, or a deployment of [themakers/proxy](https://github.com/themakers/proxy) (a Cloudflare Worker
that tunnels to any address, those behind Cloudflare too).

## What goes through it

Every agent connects to anything but loopback through its hub's gateway
(`packages/hub/src/provider-proxy.ts`): an HTTP CONNECT proxy on the hub's loopback, which dials
the target straight when the proxy is off and through the proxy when it is on. So:

- a change takes effect at once, for running agents too: what is open the old way is closed, and
  the next request goes the new way;
- with the proxy on there is no way around it: a proxy that fails fails the request (the session
  shows the error, `/hub` and `harness hub proxy` say why), never a direct connection;
- the gateway never terminates TLS nor reads what passes; it logs each connection's host, port and
  way (`provider_connect`, `provider_proxy_failed` in the hub's log), never a token or password.

Through it: the agent's own connections — every provider pi reaches by `fetch` or `WebSocket`
(Anthropic, OpenAI, Codex, Google, OpenAI-compatible ones), Bedrock (its SDK is given the gateway
as its proxy), remote HTTP MCP servers — and Claude Code's (the `claude-code` provider: the gateway
in its `HTTPS_PROXY`, with `NO_PROXY` for loopback; it sends every request through it, OAuth's
refresh included: [its documentation](https://code.claude.com/docs/en/network-config)). Not
through it: loopback (a local model, the hub itself), and what the agent's commands, tasks,
stdio MCP servers and browser do — their environment is not touched.

## Setting it

```bash
harness hub proxy                                       # what it is now
harness hub proxy on --url socks5://127.0.0.1:1080
harness hub proxy on --url http://user:password@proxy.example:3128
harness hub proxy on --url themakers-proxy+https://proxy.example.workers.dev --token-stdin < token
harness hub proxy off
```

or in `/hub`: "providers through a proxy" toggles it, "proxy" takes its address. A themakers
proxy's token is given only by `--token-stdin` (never an argument, never typed on a screen); the
hub keeps it in its settings (`~/.harness/hub/settings.json`, `agents.proxy`, mode 0600) and tells
clients only that it has one. The addresses:

| Scheme | Proxy |
|---|---|
| `socks5://[user:pass@]host:port` | SOCKS5; the provider's name is resolved by the proxy |
| `http://[user:pass@]host:port` | an HTTP proxy, by CONNECT |
| `themakers-proxy+https://<deployment>` | a themakers/proxy deployment, its token by `--token-stdin` |

## Set by the system

A hub service's configuration (`harness hub --config <file>`) sets it instead of the user, and
`/hub` shows it read-only ("set by the system"):

```json
{ "providerProxy": { "url": "themakers-proxy+https://proxy.example.workers.dev", "tokenFile": "/run/credentials/harness-alice.service/provider-proxy" } }
```

`tokenFile` is a dotenv file — `HARNESS_PROVIDER_PROXY_TOKEN=…`, a systemd credential's format —
read by the hub itself; without it the token comes from the hub's `HARNESS_PROVIDER_PROXY_TOKEN`
(e.g. `cage run … harness hub`). Either way it is the hub's alone: no agent, command or browser
gets it. The NixOS module: `services.harness.hubs.<name>.providerProxy = { url; tokenFile; }`.

## themakers/proxy

- The first connection to a target behind Cloudflare after ten minutes of quiet waits for the
  Worker's egress container: a few seconds (the agents wait up to 30 s for a connection).
- Its connections drop after 100 s of silence and when Cloudflare updates its environment: a
  request then fails like on any dropped connection, and pi and Claude Code retry it.
- Its failures, as `/hub` tells them: `client_not_allowed` (the token is refused),
  `egress_unavailable` (its way out is down), `connect_failed` (the target did not answer),
  `tunnel_unavailable` (the deployment does not answer).
- The version harness carries is pinned in `nix/npm/package.json` by its git tag and bumped by hand
  (the automatic update follows the npm registry only).
