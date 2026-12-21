# The providers' proxy

A hub can send its agents' traffic to their model providers through a proxy: a SOCKS5 or HTTP
proxy, or a deployment of [themakers/proxy](https://github.com/themakers/proxy) (a Cloudflare Worker
that tunnels to any address, those behind Cloudflare too).

## What goes through it

Every agent connects to anything but loopback through its hub's gateway
(`packages/hub/src/provider-proxy.ts`): an HTTP CONNECT proxy on the hub's loopback, which dials
the target through the proxy when it is on, and as the system says when it is off: through the
system's proxy (below) when there is one for the target, straight otherwise. So:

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
refresh included: [its documentation](https://code.claude.com/docs/en/network-config)) — and the
hub's own transcription of voice messages (OpenAI's). Not
through it: loopback (a local model, the hub itself), and what the agent's commands, tasks,
stdio MCP servers and browser do — their environment is not touched.

## The system's proxy

The system's proxy is the one the standard variables of the environment name, as curl, git and
Claude Code read them (`packages/protocol/src/system-proxy.ts`):

- `HTTPS_PROXY` for TLS (every port but 80), `HTTP_PROXY` for port 80, `ALL_PROXY` for what they
  leave; each in lower case first, then upper case; an empty one is none;
- `NO_PROXY`: hosts reached straight — a host and its subdomains (`example.com`, `.example.com`),
  `host:port`, an IP, `*`; loopback is always straight;
- the kinds harness dials: `http://[user:pass@]host:port` (CONNECT) and
  `socks5://`/`socks5h://[user:pass@]host:port`; an address without a scheme is an HTTP proxy.
  Another kind fails its connections (`proxy_invalid`): a proxy the system names is never passed by.

The way of every connection of harness:

| Traffic | Way |
|---|---|
| the providers' (the agents', Claude Code's, Bedrock's, remote HTTP MCP servers', the transcription) | the hub's gateway: the providers' proxy when it is on; else the system's proxy, when it names one for the target; else straight |
| the hub's and the window's own requests (update checks, pairing with another machine's hub) | the system's proxy, else straight |
| the agents' commands, tasks, stdio MCP servers, browser | theirs: they get the hub's environment, the variables included |
| loopback | straight |

A system proxy that fails fails the connection (502 and its code to the agent; `/hub` and
`harness hub proxy` tell it), never a straight one. `harness hub proxy` and `/hub` say the way
while the providers' proxy is off: `through the system proxy http://…` or `straight`.

The hub reads the variables of its own environment when it starts. Where they are set for it:

- a hub inside a harness window: the window's terminal (your shell's environment);
- a hub run by systemd as a user service: `~/.config/environment.d/*.conf` (with home-manager,
  `systemd.user.sessionVariables`), then the service started again;
- a hub run by launchd: the `EnvironmentVariables` of its job.

## Setting it

```bash
harness hub proxy                                       # what it is now
harness hub proxy on --url socks5://127.0.0.1:1080      # an address without credentials
printf '%s' "$PROXY" | harness hub proxy on --stdin     # an address with credentials, from stdin
harness hub proxy off
```

or in `/hub`: "providers through a proxy" toggles it, "proxy" takes an address without
credentials. A proxy is one address, its credentials inside it: the user and password of SOCKS5
and HTTP, a themakers proxy's token as its user. An address with credentials is given only by
`--stdin` (never an argument, which the process list shows; never typed on a screen); the hub keeps
it in its settings (`~/.harness/hub/settings.json`, `agents.proxy`, mode 0600) and tells clients
only the address without them and that it has some. The addresses:

| Scheme | Proxy |
|---|---|
| `socks5://[user:pass@]host:port` | SOCKS5; the provider's name is resolved by the proxy |
| `http://[user:pass@]host:port` | an HTTP proxy, by CONNECT |
| `themakers-proxy+https://<token>@<deployment>` | a themakers/proxy deployment, its token the address's user |

A token or password with `@`, `/`, `:` or `%` in it is written percent-encoded (`%40`, `%2F`,
`%3A`, `%25`).

### Set up by an agent

The operator may ask an agent to set the proxy up. The agent agrees it in its plan first: which
proxy, and that it will ask for its secret. It then asks the operator for the address without
credentials (`ask_user`), asks for the address with them as a secret (`ask_secret`, the value never
reaching the agent), and gives it to the hub from the secret's variable:
`printf '%s' "$HARNESS_PROXY_URL" | harness hub proxy on --stdin`. `harness hub proxy` then shows
the way taken.

## Set by the system

A hub service's configuration (`harness hub --config <file>`) sets it instead of the user, and
`/hub` shows it read-only ("set by the system"):

```json
{ "version": 2, "providerProxy": { "file": "/run/credentials/harness-alice.service/provider-proxy" } }
```

The address is a secret (its credentials inside). `file` is a dotenv file —
`HARNESS_PROVIDER_PROXY=themakers-proxy+https://<token>@<deployment>`, a systemd credential's
format — read by the hub itself; without `file` (`"providerProxy": {}`) the address comes from the
hub's `HARNESS_PROVIDER_PROXY` (e.g. `cage run … harness hub`). Either way it is the hub's alone:
no agent, command or browser gets it. The NixOS module:
`services.harness.hubs.<name>.providerProxy.file`. A configuration of an earlier harness
(`providerProxy { url, tokenFile }`) is refused at the hub's start, saying what to write instead.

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
