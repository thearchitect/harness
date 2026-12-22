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
  shows the error, a line over the field, the panel and `harness hub proxy` say why), never a
  direct connection;
- the gateway never terminates TLS nor reads what passes; it logs each connection's host, port and
  way (`provider_connect`, in the hub's log) and each failure's code and error
  (`provider_proxy_failed`), never a token or password. `tunnel_unavailable` is the proxy's silence;
  `proxy_client_failed` is a failure of harness's own client of it.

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

A system proxy that fails fails the connection (502 and its code to the agent; the panel and
`harness hub proxy` tell it), never a straight one. `harness hub proxy` and the panel say the way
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

or in the panel, HUB → PROVIDERS PROXY (`/panel proxy`): `proxy` switches it, `address` takes an
address without credentials (`enter` applies it). A proxy is one address, its credentials inside it: the user and password of SOCKS5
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

The operator may ask an agent to set the proxy up (the `system-config` skill does it this way):

1. In its plan the agent names the proxy and the secret it will ask for (`ask_secret`: its
   variable, what it is, what for, where to get it, where it is kept); the operator agrees to it
   with the plan.
2. It asks the operator for the address without credentials (`ask_user`): the scheme, the host,
   the port or the deployment.
3. It asks for the credentials as a secret (`ask_secret`, e.g. `HARNESS_PROXY_CREDENTIALS`: a
   themakers proxy's token, or `user:password`); the value never reaches the agent.
4. It gives the hub the whole address from the secret's variable, e.g.
   `printf 'themakers-proxy+https://%s@%s' "$HARNESS_PROXY_CREDENTIALS" proxy.example.workers.dev | harness hub proxy on --stdin`.
5. It checks: `harness hub proxy` says `on · credentials set`, and the hub's log has
   `provider_connect` through the proxy after the next request of a session (`harness logs`).
6. It writes the address without credentials and the decision into the `AGENTS.md` of the user's
   configuration repository.

## Set by the system

A hub service's configuration (`harness hub --config <file>`) declares its address instead of the
user's, and the panel shows the address read-only (`system`). Declared, it is off unless
`enabled`; switching it on and off stays the user's (the panel, `harness hub proxy on|off`), and the
user's switch wins over `enabled` — a proxy that refuses is one switch from off, never a dead end:

```json
{ "version": 3, "providerProxy": { "file": "/run/credentials/harness-alice.service/provider-proxy", "enabled": false } }
```

The address is a secret (its credentials inside). `file` is a dotenv file —
`HARNESS_PROVIDER_PROXY=themakers-proxy+https://<token>@<deployment>`, a systemd credential's
format — read by the hub itself; without `file` (`"providerProxy": {}`) the address comes from the
hub's `HARNESS_PROVIDER_PROXY` (e.g. `cage run … harness hub`). Either way it is the hub's alone:
no agent, command or browser gets it. The NixOS module:
`services.harness.hubs.<name>.providerProxy.file` and `.enable` (default off). A configuration of
format 2 had its proxy always in use: it reads as `enabled`. One of an earlier harness
(`providerProxy { url, tokenFile }`) is refused at the hub's start, saying what to write instead.

## themakers/proxy

- The first connection to a target behind Cloudflare after ten minutes of quiet waits for the
  Worker's egress container: a few seconds (the agents wait up to 30 s for a connection).
- Its connections drop after 100 s of silence and when Cloudflare updates its environment: a
  request then fails like on any dropped connection, and pi and Claude Code retry it.
- Its failures, as the hub's log names them (the panel says them in words): `client_not_allowed` (the token is refused),
  `egress_unavailable` (its way out is down), `connect_failed` (the target did not answer),
  `tunnel_unavailable` (the deployment does not answer).
- The version harness carries is pinned in `nix/npm/package.json` by its git tag and bumped by hand
  (the automatic update follows the npm registry only).
