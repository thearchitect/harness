# The hub protocol

A client and a hub exchange frames, one JSON object per line on a unix socket, a WebSocket or
in-process; fields are in the [reference](reference/hub.md).

## Handshake

The client's first frame is `hello` (protocol version, what the client is, its machine, a device
token on the network endpoint, capabilities). The hub answers `welcome` (its protocol and harness versions,
its name, who holds it, the user and host it runs as, its machine) or `refused` with the reason (`version_mismatch`, `unauthorized`,
`invalid_record`) and closes.

A machine is `<user>@<short host>`: the OS user, `@`, the host name up to its first dot
(`packages/protocol/src/machine.ts`); it is not configurable. A client on the unix socket or over
SSH names its machine in `hello` (`machine`), else it is refused (`invalid_record`); a device by its
token may omit it and is then the machine of its name; the hub's agents and the window that holds
it are the hub's machine. The hub keeps it on the connection and logs it with `connect`. A unix socket trusts its owner: the socket's directory is the
user's (0700). The hub is its user's alone: every connection it accepts is that user.

## Transports

The same frames go over the hub's unix socket, over SSH (`ssh user@host harness hub attach` joins
ssh's stdio to that machine's socket) and over the network endpoint's WebSocket (`/ws`).

## Devices

On the network endpoint a device connects to `wss://<hub>/ws` with its device token in `hello`,
or, for a browser, with its `harness_device` cookie (from the hub's own page only: its Origin must
be the hub's). A device gets its token by pairing: `device_pair` (`/hub`, `harness hub device
add`) makes a one-time code (ten minutes, stored as a SHA-256 hash); the device sends it to `POST
https://<hub>/pair { code, name?, cookie? }` and receives `{ device, token }` — or, with
`cookie: true`, `{ device }` and the token as an `HttpOnly; Secure; SameSite=Strict` cookie. The
token is stored as a hash; the code is spent. `POST /unpair` from the hub's page revokes the
browser's device and clears its cookie. `device_revoke` closes a device's connections at once
(`refused` with `unauthorized`). `hub_status` and the `hub` event tell the network access, the
devices and the codes of the last ten minutes, and (`update`, when there is any) what is new for the
hub's own bundle: another bundle installed (`installed`), master's new commits (`commits`).

## Operations and events

`req` frames run control operations (start, attach, list, files, the hub's settings, the store of
the web client on the connection, harness's documents of the hub's bundle for the help:
`docs_list`, `docs_read`) and get one `res` with the same id. `evt` frames tell every
connection what changed: the agents, their summaries, the workspace, the hub's status.

The workspace (`workspace_get`, the `workspace` event) is the tabs with their revision, and
`editing`: the sessions whose draft is open in a prompt editor now. A draft is written over the
text it was made from (`workspace_draft_set` `base`): another text there is a `conflict`, one in
a prompt editor `draft_locked`; the client reads the workspace again and gives way to its text
([architecture.md](../architecture.md#consistency-between-processes)). The tabs change by what a
client means (`workspace_change`: open after a session, close, replace, move after a session,
separate before a session, name a separator, seen — `protocol/src/workspace-changes.ts`; a
separator given a name is kept, its block emptied or not, until its name is cleared): each is defined on any state of the tabs and idempotent,
`seen` only grows, so there is no conflict and nothing to retry; a change of nothing writes nothing
and tells no one. A client sends one such write at a time (what it changes meanwhile goes as the
next one) and shows its changes over the hub's copy until the answer confirms them.

The hub's status (`hub_status`, the `hub` event) tells, besides its network and devices, whether
it keeps its machine awake while an agent works (`keepAwake`: on, held now, available on its
machine, why not; the setting `hub.keepAwake`), and its update in its configuration (`updateRun`:
whether its bundle's manifest has a recipe, and the update's state as `harness update` keeps it,
whoever started it), and, on macOS only, the permissions of its machine (`permissions`: each
`{ service, target?, name?, state, reason? }`, `state` one of `granted`, `denied`, `not-granted`,
`not-asked`, `unknown`; [architecture](../architecture.md#who-answers-to-macoss-privacy-checks)).
`permissions_check` checks them again (a hub not on macOS answers its status without them), and
`permissions_request { service, target? }` asks for one, answered when its dialog closed: macOS's
question while it was never answered, else its System Settings pane on the hub's machine
(`unsupported` on a hub not on macOS). `update_start` runs bump and build in the background (`from: "build"`: a
failed build again), `update_cancel` stops it and puts the lock back, `update_apply` stops the
hub's agents and switches or rolls back — by the asking window in its terminal (`terminal`), else
by the hub apart from itself ([install.md](../operations/install.md#updating-harness)).

## Following agents

`agent_attach` at the `summary` level gives only `summary` events (status, mode, title, waiting
interactions, tasks, the last outcome), at each change of it; a client slow to read gets only the
latest (a whole value: [architecture.md](../architecture.md#consistency-between-processes)). A
summary carries its change's number (`seq`, the hub's count for the agent): of two copies, a
client keeps the greater. At the
`full` level the answer carries the agent's snapshot, and the agent's records go to the connection
in `hap` frames from the attach on, before the answer and after it alike: the snapshot names the
last record and the last revision of the agent's whole values it includes
([hap.md](hap.md#snapshot-and-stream)).

An agent's exit (`agent_exited`, with its code and the number of its last record) is told after its
stream ended: every record it wrote reaches the clients first, its last summary too. An end the hub
did not ask for, by a signal or with a code other than 0, is a crash: `crashed` says why in a line,
read from the agent's stderr (`log/agents/<id>.stderr`, which the agent writes itself) — `out of
memory` (V8's line), `signal <NAME>`, the agent's own last line of its end (cut to 200
characters), its last line, or `exit <code>` — and the hub logs it (`agent_crashed`). An agent the
hub stopped because it took nothing of what must reach it is told the same way
(`connection_overrun: <bytes> bytes waited for the agent`). What the hub holds for it (an attach
waiting for its snapshot, a call passed to it) is answered `agent_gone` before its exit is told; a
call to it still unanswered then never will be, and the client fails it (`agent_gone`). A terminal's
output and exit are numbered the same way in the terminal's own stream (`terminal_output`,
`terminal_exit`), and `terminal_open` answers with the screen and the last of them it includes.

Agents do not depend on clients: detaching or disconnecting leaves an agent running. The hub
unloads an agent nobody follows in full that has no run, no open interaction and no live task
after 30 minutes; its session stays and opens again with `agent_start`. One session is served by
at most one agent of the user on the machine (`~/.harness/run/locks/`).

A new session has its id before any agent: `session_new` gives it at once, the client opens its
tab on it, and `agent_start { cwd, sessionId }` starts the agent that creates the session with that
id (its file is written with its first message). A stored session's tab opens on its file the same
way, `agent_start { sessionFile }`: its agent runs in the directory its header names, never in one
a client gives; both show `starting...` until their agent is up. A stored session whose directory is
gone is refused with `folder_gone`: it goes on forked into another, `session_fork { sessionFile, cwd }`
— the library's fork (`SessionManager.forkFrom`, as its command line forks): a new session in `cwd` with the
whole history, its header's parent the original, which stays as it was; its agent starts on it as
on any stored session ([operations/sessions.md](../operations/sessions.md)).

## Journals

A session's journal is its file, as pi writes it in its agent; what is written reaches a client from
it alone ([hap.md](hap.md#snapshot-and-stream)). An entry is named by its file, the journal's
generation and its number `n`: its line in the file, from 1 (the header is line 0). The generation
is the first 16 hex characters of the SHA-256 of the header line: another one is another file at
that path (a rewrite of pi's), which a client copies anew.

`journal_read { file, generation, from, to, limit? }` answers with the entries numbered `from` to
`to` (`to` exclusive), each `{ n, line }`, `line` the file's line as it is, with the journal's
generation and count: at most the client's `limit { entries, bytes }` and never more than 2000
entries or 8 MB (one at least, however large) an answer; `next` names the first entry of the range
not read, absent when the range was read whole, and the client asks again from it; a blank or
malformed line has its number and no entry. Another generation than the one named
(empty: none known) is the error `generation_changed`, which names the file's (`generation`).

`output_lines { session, ref, from, count, before? }` reads a command's output by line from its
session's store (`~/.harness/log/commands/<session>.db`, opened read-only for the request: only the
session's agent writes it, and it need not be up) for a window of a task's output: `ref` a task
(`t12`) or a bash call (`b57`); `from` a line's number — the lines from it on, at most `count`, and
up to `before` lines before it — or `"end"`, the last `count`. The lines are those a window shows
(`stdout`, `stderr`, `file` with its path; never `shown`), each `{ n, ms, channel, path?, text }`
with its text as a terminal's line shows it; a line the store keeps in pieces comes as its pieces.
At most 2000 lines or 1 MB of text (one at least), those from `from` on first; `from`–`to` names the
numbers the answer holds every line of, `end` the number after the command's last line, `total`
its lines on those channels. An output no longer kept is `not_found`; a task in a terminal is
`unsupported` (its screen is its output).

The hub indexes the journals (`~/.harness/hub/index.db`: each entry's place, never its text) and
tells every client — not the agents' own connections — what a pass over a journal found new:
`journal_appended { file, sessionId, generation, count, entries? }`, the new entries inline when they
take 256 KB or less, else the hint alone and the client reads what it lacks. A pass follows each
write an agent tells (`harness_journal`), a read and a list: so a session without an agent is told
too, when the list finds its file changed. `sessions_list` names each session's `generation` and
`count`: a copy with both the same is current, and a lost hint is made good by the next list. A
subagent's session names `parentSession`, the session file of the agent that started it.

An agent is a client of its hub too, over its own connection: it reads any session (`sessions_list`,
`agents_list`, `journal_read`), starts one as a window does (`session_new`, `agent_start`,
`workspace_change`) and writes to another's agent (`harness_prompt`). Its `harness_prompt` may
name `from: { session, name }`, another session's message: the hub sets `from.session` to the
writing agent's own session, and drops a `from` that a client's connection names.

## Browsers

The machine's browser is the hub's browser host's ([operations/browser.md](../operations/browser.md)):
`browser_open { url? }` opens it or brings it to the front, with `url` in a new tab of the operator's
(from a client only: an agent gets `forbidden`); `browser_call { caller, profile?, op: run | show |
tabs }` is a model's call, for its agent (`caller`, `<hub>/<agent>`): in the machine's browser, or in
a session's own `profile`.

## MCP channels

A client lends its home hub's MCP servers to another hub: `mcp_offer { machine, servers }`, its own
offer by its connection (an empty list withdraws it). What a machine lends is what its windows lend:
a second window takes nothing from the first, and the machine's servers leave the sessions with its
last window. A channel to a server: `channel_open { server, caller }` runs one of this hub's servers
its windows may lend for the caller; `channel_open { machine, server, caller }` reaches one a client
lends — the hub sends a window of that machine that lends it `chan_open { id, server, caller }`. Then
`chan { id, data }` frames carry the server's JSON-RPC both ways, a line each, passed through;
`chan_end { id, error? }` ends it after the sender's last message, and the other side ends its own.
A connection that closes ends its channels; a lender's end with why (another window of the machine
to call through again, or the machine not reachable) before the sessions are told what is lent now.
The servers this hub's windows may lend — the bundle's and the user's `mcp.json`'s, each with whether
it can be lent — are its status's `mcpServers`, kept as the file changes.

The operator's message to an agent (`harness_prompt`) carries the machine it came from: the hub sets
`machine` to its connection's (a client's word is never taken); an agent's message to its subagent
carries that agent's operator's machine. The agent names it in the selector of each run.

## Sign-ins' ways back

A sign-in on the hub's machine (a provider's login, an MCP server's) waits for the browser on a
loopback port its link names (`redirect_uri=http://127.0.0.1:<port>/…`). A window on another
machine that opens such a link listens on that port itself and passes each request of the browser
on: `callback_relay { host, port, target }` (`target`: path and query) is a GET there, answered
`{ status, headers: { content-type?, location? }, body }` (base64, up to 1 MB) as the listener
answered; nothing listening is `not_listening` (`packages/protocol/src/callback.ts`,
`docs/operations/hub.md`).

## The providers' proxy

`hub_status` tells `providerProxy { enabled, url?, credentials, system?, source, problem? }`:
whether the agents reach their providers through a proxy, its address without its credentials,
whether the address has credentials (a user and password, a themakers proxy's token; never their
value), the system's proxy of the hub's environment (the way while this one is off, without a user
or password), whether the user or the system's configuration sets it, and the last failure to reach
the proxy in use (`{ code, at }`) until a connection goes through. `hub_provider_proxy_set
{ enabled?, url? }` changes the user's — `url` the whole address, its credentials inside —
(`url` is `forbidden` when the system sets the address; `enabled` is the user's either way); it takes effect at once (docs/operations/proxy.md). `settings_get` never returns it.

## The store of secrets

`hub_status` tells `secrets { root, state, reason? }`: where the user's store of secrets is (`~/…`),
and whether this machine's key opens it (`ready`), or why not (`no-key`, `failed`, with `reason`).
`secrets_check {}` makes the hub look at it again — made when missing, this machine's key added, the
proxy's credentials moved into it, the secrets the hub holds read again — and answers with the
status (`harness secret set`, `reencrypt` and `harness doctor --fix` ask it;
docs/operations/install.md, Secrets).

## Errors

Every failed request names a code (`packages/protocol/src/errors.ts`): `unauthorized`,
`forbidden`, `not_found`, `version_mismatch`, `session_locked`, `invalid_record`,
`agent_failed`, `agent_gone`, `conflict`, `draft_locked`, `folder_gone`, `not_listening`, `unsupported`,
`generation_changed`, `internal`.
