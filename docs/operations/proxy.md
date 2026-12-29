# The providers' proxy

A hub can send its agents' traffic to their model providers through a proxy: a SOCKS5 or HTTP
proxy, or a deployment of [themakers/proxy](https://github.com/themakers/proxy) (a Cloudflare Worker
that tunnels to any address, those behind Cloudflare too).

## What goes through it

Every agent connects to anything but loopback through its hub's gateway
(`packages/proxy/src/gateway.ts`): an HTTP proxy on the hub's loopback, which dials
the target through the proxy when it is on, and as the system says when it is off: through the
system's proxy (below) when there is one for the target, straight otherwise. So:

- a change takes effect at once, for running agents too: what is open the old way is closed, and
  the next request goes the new way; `harness hub proxy` and the panel answer once every agent has
  taken it;
- with the proxy on there is no way around it: a proxy that fails fails the request (the session
  shows the error, a line over the field, the panel and `harness hub proxy` say why), never a
  direct connection;
- the gateway never terminates TLS: it joins a tunnel (CONNECT) to its target, and passes a plain
  `http://` request on as it is; it logs each connection's host, port and
  way (`provider_connect`, in the hub's log) and each failure's code and error, the step that
  failed (`connect` to the proxy, its `tls`, `connect-tunnel` through it) and the proxy's answer
  (`provider_proxy_failed`), never a token or password. `tunnel_unavailable` is the proxy's silence:
  its client tells no more, so harness makes the proxy's handshake once more itself to learn the step
  and the answer (one at a time, up to 10 s; the request does not wait for it);
  `proxy_client_failed` is a failure of harness's own client of it.

The agent's process has this one way out, whoever connects in it: a provider, a login, a remote MCP
server, an extension (`packages/extension/src/core/provider-gate.ts`):

- its environment names the gateway as the proxy (`HTTPS_PROXY`, `HTTP_PROXY`), so the programs it
  starts for itself inherit it: magic-context's background agents, Claude Code (the `claude-code`
  provider sends every request so, OAuth's refresh included:
  [its documentation](https://code.claude.com/docs/en/network-config)), Lightpanda;
- its `fetch`, `WebSocket`, `node:http` and `node:https` go to the gateway;
- while the proxy is on, any other connection of the process that is not direct (below) is refused:
  the error names the host and how to let it go direct, the agent's log has
  `provider_direct_refused`. Turning the proxy on closes such connections that are open.

The hub's own transcription of voice messages (OpenAI's) goes through the gateway too.

Not through it: loopback (a local model, the hub itself), and what is yours — the agent's commands
and tasks, language servers, the stdio MCP servers you configured, the terminal: they get the
environment as the system gave it.

The limit: a program the agent starts for itself is asked to use the gateway, by its environment; one
that ignores these variables connects as it likes. None of the bundle's does.

### What goes direct

With the proxy on, these go past it, as with the proxy off:

- loopback, private and link-local networks (10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16,
  fc00::/7, fe80::/10) and `metadata.google.internal`. 198.18/15 is not among them: some VPN clients
  give its addresses for real sites;
- your list: a name (`db.example.com`), a name's subdomains (`*.infra.example.com`, not
  `infra.example.com` itself), an address or a network (`203.0.113.0/24`).

```bash
harness hub proxy direct                              # the lists
harness hub proxy direct add '*.infra.example.com'
harness hub proxy direct remove '*.infra.example.com'
```

or in the panel, HUB → PROVIDERS PROXY: `+ direct` adds one, an emptied `direct` field removes it. A
machine of a private network that you reach by its name is listed by that name: harness never looks a
name up to decide, which would tell the network's DNS the providers you use. The network interface a
connection would take decides nothing either: a VPN that takes all traffic would carry the
providers' past the proxy unseen.

### The browser

A session's own profile (a model's work browser) always goes the agents' way, through the gateway,
without its WebRTC's direct connections; its connections are in the hub's log as the agents' are, and
the proxy's failure is the panel's problem.

The machine's browser goes through the providers' proxy when you switch it on — the panel, HUB →
PROVIDERS PROXY, `browser`, or `harness hub proxy browser on` — and the proxy itself is on; else
Chrome's own way, as any Chrome (the system's settings). harness's extension in the browser sets
its way as the hub says, at once, the pages open included: through a proxy of the browser's own,
beside it (`browser-proxy`, run by the browser's holder: it outlives the hub too), which goes the
providers' proxy. The proxy's switch, its address and the direct list are followed the same way.

| `browser` | the proxy | the browser's way | its calls (WebRTC) |
|---|---|---|---|
| off | any | Chrome's own | Chrome's own |
| on | off | Chrome's own (`browser` greyed) | Chrome's own |
| on | on | the providers' proxy, never past it | through it; `webrtc` off: straight, showing this machine's address |

`webrtc` (the panel, `harness hub proxy webrtc on|off`) is on by default: calls go through the proxy
too, or not at all where they cannot (a call needs UDP, which few proxies carry). The sites reached are
not in any log; a failed connection is, by its target (`host:port`), code, step and the proxy's
answer (`harness logs --source browser-proxy`). The panel shows a failure under `browser`, with what
keeps the way from being set: another extension, or a policy of the machine, holding the browser's
proxy setting. The browser's own error (`ERR_TUNNEL_CONNECTION_FAILED`) shows there until a request
gets through the proxy again; then `last failure 08:55`, its time, in the muted colour.

The extension's window (its button in Chrome's toolbar) shows the way and has both switches. With a
hub running they are the hub's (`managed by the harness hub`); without one, a switch takes effect at
once and lasts until a hub comes, which brings its own back (`harness restored the hub's settings`).
Its badge: empty, Chrome's own way; `on`, through the proxy; `!`, a problem (its words in the
window).

Nothing goes past the proxy you chose: until its extension has set the way (as the browser starts),
with the extension off, and in incognito windows (no extension is let in) the browser goes through
its own proxy, which goes the providers' proxy whenever it is on; WebRTC stays strict until the
extension sets it (each profile's preference, laid at each launch). A browser's proxy started
without the hub's way (it ended and the holder started it again while no hub ran) holds what the
browser asks for ten seconds, then refuses it (`not_configured`, "no way given" in the panel) until a
hub gives it one; when the operator's proxy does not answer, the page fails. The browser's proxy listens on eight ports of
loopback (Chrome keeps no more than about 150 connections to one proxy), open to your processes alone
on Linux; on macOS to any process of the Mac while the browser runs.

Chrome takes no password for a proxy in its settings, so the gateway has a door of its own for the
sessions' profiles, and the machine's browser's proxy its ports, on loopback, without one: open to processes of the hub's user (on Linux checked by the kernel's table;
macOS tells it to no ordinary process, so there any process of the Mac may use it while the hub
runs).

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
| the agents' commands, tasks, stdio MCP servers | theirs: they get the hub's environment, the variables included |
| the machine's browser | its own proxy: the system's proxy, else straight; the providers' way when its switch is on (below) |
| a session's own browser profile | the hub's gateway, as the providers' |
| loopback | straight |

A system proxy that fails fails the connection (502 and its code to the agent; the panel and
`harness hub proxy` tell it), never a straight one. `harness hub proxy` and the panel say the way
while the providers' proxy is off: `through the system proxy http://…` or `straight`.

The hub reads the variables of its own environment when it starts. Where they are set for it:

- a hub inside a harness window: the window's terminal (your shell's environment);
- a hub run by systemd as a user service: `~/.config/environment.d/*.conf` (with home-manager,
  `systemd.user.sessionVariables`), then the service started again;
- a hub run by launchd: the `EnvironmentVariables` of its job; `harness hub service`'s also your
  login shell's environment (`~/.zprofile`, fish's `config.fish`), then the service started again.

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
`--stdin` (never an argument, which the process list shows; never typed on a screen). The hub keeps
its credentials in your store of secrets (`harness:proxy.env`, `HARNESS_PROVIDER_PROXY`:
[install.md](install.md#secrets)) once a key of this machine opens it: its settings
(`~/.harness/hub/settings.json`, `agents.proxy`) keep the address without them, marked `secret`,
and the hub reads the whole address from the store at its start and at each change. A store without
this machine's key leaves the whole address in the settings (mode 0600); the hub moves it into the
store by itself once the store has the key (at its start, or `harness doctor --fix`). An address
without credentials, or none, takes what the store kept of the proxy out of it. Clients are told only
the address without credentials and that it has some. The addresses:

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
6. It asks what the agents reach on the user's own network by name — databases, internal services
   — and lists it: `harness hub proxy direct add <host>`.
7. It writes the address without credentials and the decision into the `AGENTS.md` of the user's
   configuration repository.

## Set by the system

A hub service's configuration (`harness hub --config <file>`) declares its address instead of the
user's, and the panel shows the address read-only (`system`). Declared, it is off unless
`enabled`; switching it on and off stays the user's (the panel, `harness hub proxy on|off`), and the
user's switch wins over `enabled` — a proxy that refuses is one switch from off, never a dead end:

```json
{ "version": 4, "providerProxy": { "file": "/run/credentials/harness-alice.service/provider-proxy", "enabled": false, "direct": ["*.infra.example.com"] } }
```

The address is a secret (its credentials inside). `file` is a dotenv file —
`HARNESS_PROVIDER_PROXY=themakers-proxy+https://<token>@<deployment>`, a systemd credential's
format — read by the hub itself; without `file` (`"providerProxy": {}`) the address comes from the
hub's `HARNESS_PROVIDER_PROXY` (e.g. `cage run … harness hub`). Either way it is the hub's alone:
no agent, command or browser gets it; it is the system's deployment secret, never kept in the
user's store of secrets. The NixOS module:
`services.harness.hubs.<name>.providerProxy.file`, `.enable` (default off) and `.direct`. `direct` is
a list of what goes past the proxy (above), beside the user's own. A configuration of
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
