# Hub protocol reference

<!-- Generated from packages/protocol/src/schemas.ts by packages/testkit/src/docs/write-reference.ts; do not edit. -->

Frames between a client and a hub, one JSON object per line ([behavior](../hub.md)).

Protocol version: 21.

## Client frames

### `hello`

The first frame of a connection; answered with welcome or refused.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"hello"` | yes |  |
| `protocol` | integer | yes | PROTOCOL_VERSION of the client (version.ts) |
| `client` | string | yes | What the client is: tui, app, test |
| `machine` | string |  | The client's machine, <user>@<host> (protocol/machine.ts): required on the unix socket and over SSH; a device may omit it (its name is taken) |
| `token` | string |  | A device token on the network endpoint; none on local endpoints |
| `capabilities` | string[] |  | What the client can draw besides typed data: component-bridge |

### `req`

A control operation; answered with one res frame of the same id.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"req"` | yes |  |
| `id` | string | yes | Chosen by the client; the res frame carries it back |
| `op` | string | yes | A control operation (see Operations) |
| `args` | any | yes | The operation's arguments |

### `hap`

A HAP record for an agent; requests are answered by the agent with the same id.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"hap"` | yes |  |
| `agent` | string | yes | The agent id |
| `rec` | { type } | yes | The HAP record for the agent |

### `chan`

A message of a channel: channel_open's, or one the hub opened with chan_open.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"chan"` | yes |  |
| `id` | string | yes | The channel |
| `data` | string | yes | One message (an MCP server's JSON-RPC message) |

### `chan_end`

This side of a channel ends, after its last message; the other side ends its own.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"chan_end"` | yes |  |
| `id` | string | yes | The channel |
| `error` | string |  | Why this side could not go on |

### `answer`

The answer to the hub's ask of the same id.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"answer"` | yes |  |
| `id` | string | yes | The ask's id |
| `ok` | boolean | yes |  |
| `data` | any |  | client_settings_get: { values }; client_settings_apply: { outcomes } |
| `error` | string |  | Why the client could not |

## Hub frames

### `welcome`

The answer to hello.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"welcome"` | yes |  |
| `protocol` | integer | yes |  |
| `harness` | string | yes | The hub's harness version |
| `hub` | string | yes | The hub's name |
| `host` | `"client"` \| `"service"` | yes | Who runs the hub: a client window holding it, or a service (harness hub) |
| `pid` | integer | yes | The hub's process |
| `user` | string | yes | The user the hub (and its agents) run as |
| `hostname` | string | yes | The hub's machine |
| `machine` | string | yes | The hub's machine identity: <user>@<short host> (protocol/machine.ts) |

### `refused`

The connection is refused; the hub closes it.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"refused"` | yes |  |
| `error` | any | yes | { code, message } (errors.ts) |

### `res`

The answer to a req.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"res"` | yes |  |
| `id` | string | yes |  |
| `ok` | boolean | yes |  |
| `data` | any |  | The operation's result |
| `error` | any |  | { code, message } |

### `evt`

A hub event.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"evt"` | yes |  |
| `event` | any | yes | A hub event (see Hub events) |

### `hap`

A record of an agent this connection follows in full (and answers to its requests).

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"hap"` | yes |  |
| `agent` | string | yes |  |
| `rec` | any | yes | A HAP record of the agent |

### `chan_open`

The hub asks a lending client for a channel to an MCP server of its machine; the client opens it on its own hub (channel_open) and passes the messages, or ends it with an error.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"chan_open"` | yes |  |
| `id` | string | yes | The channel |
| `server` | string | yes | An MCP server the client's machine lends |
| `caller` | string | yes | Who calls |

### `chan`

A message of a channel.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"chan"` | yes |  |
| `id` | string | yes |  |
| `data` | string | yes | One message |

### `chan_end`

The hub's side of a channel ends, after its last message.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"chan_end"` | yes |  |
| `id` | string | yes |  |
| `error` | string |  | Why |

### `ask`

The hub asks a client something of its own: its interface settings (client_settings_get → { values }), or changes of them applied to its store over the current values (client_settings_apply → { outcomes }); answered with an answer frame.

| Field | Type | Required | Description |
|---|---|---|---|
| `k` | `"ask"` | yes |  |
| `id` | string | yes | The answer frame carries it back |
| `ask` | any | yes | { op: client_settings_get } \| { op: client_settings_apply, changes: [{ key, value, ifRevision }] } |

## Operations

### `sessions_list`

Sessions stored on the hub, newest first, with the agent serving each, its journal's generation and count of entries (what a client copied is current when both are the same), its file's mtime and whether it is a subagent's. → { sessions }

| Field | Type | Required | Description |
|---|---|---|---|
| `cwd` | string |  | Only sessions of this directory |

### `journal_read`

A session journal's entries by number, as its file holds them (each line as it is), at most the client's limit and never more than 2000 or 8 MB (at least one) an answer; next, the number of the first entry of the range not read, absent when the range was read whole: the client asks again for the rest. Another generation than the one named is the error generation_changed naming the file's. → { generation, count, entries: [{ n, line }], next? }

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | string | yes | A session file from sessions_list, or a running agent's |
| `generation` | string | yes | The journal's generation the client copies (sessions_list, journal_appended, a snapshot's journal); empty when it knows none |
| `from` | integer | yes | The first entry's number (the file's line, 1 the first after the header) |
| `to` | integer | yes | The number after the last |
| `limit` | { entries, bytes } |  | The page the client asks for; the hub's own limits (2000 entries, 8 MB) when absent, and never more than them |

### `output_lines`

A command's output by line, from its session's store, running or not and its agent up or not: the lines a window shows (stdout, stderr, file, each played as a terminal's line shows it, a line over the store's piece in its pieces), each with its number, its time since the command started (ms) and its channel. At most 2000 lines or 1 MB of text (at least one line), those from `from` on first. from–to (to exclusive): the numbers the answer holds every line of; end: the number after the command's last line; total: its lines on those channels. not_found when its output is not kept; a task in a terminal is refused (its screen is its output). → { lines: [{ n, ms, channel, path?, text }], from, to, end, total }

| Field | Type | Required | Description |
|---|---|---|---|
| `session` | string | yes | The session whose command it is (its id; a subagent's own session for its tasks) |
| `ref` | string | yes | The command in that session: a task (t12) or a bash call (b57) |
| `from` | integer \| `"end"` | yes | Where the lines start: a line's number, or the command's end |
| `count` | integer | yes | At most this many lines from `from` on (from the end: the last this many) |
| `before` | integer |  | With a number in from: up to this many lines before it too |

### `agents_list`

The agents running on the hub with their summaries. → { agents }

No fields.

### `docs_list`

harness's documents of the hub's bundle, for the operator's help: index.md first, then by path. → { docs: [{ path, title }] }

No fields.

### `docs_read`

One document whole (up to 256 KB); not_found for anything but a .md within docs/. → { path, title, text }

| Field | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | A document's path within docs/, as docs_list gives it |

### `session_new`

A new session's id, at once, before any agent: its tab opens on it and its agent starts on it (agent_start sessionId). → { sessionId, cwd }

| Field | Type | Required | Description |
|---|---|---|---|
| `cwd` | string | yes | The session's directory; ~ is the hub user's home |

### `session_fork`

The session forked into another folder by the library (as pi --fork): a new session with its whole history, the original kept as it was; its agent starts on it (agent_start sessionFile). → { sessionId, sessionFile, cwd }

| Field | Type | Required | Description |
|---|---|---|---|
| `sessionFile` | string | yes | The stored session to fork, from sessions_list |
| `cwd` | string | yes | The folder the fork works in; ~ is the hub user's home; it must exist |

### `agent_start`

Starts an agent on a stored session (sessionFile) or a new one (cwd), or returns the one serving the session already. → { agent }

| Field | Type | Required | Description |
|---|---|---|---|
| `cwd` | string |  | A new session's directory; ~ is the hub user's home; none with sessionFile (a stored session's is its header's) |
| `sessionFile` | string |  | Open this stored session, in its header's directory; with no cwd |
| `sessionId` | string |  | A new session's id (session_new's); with cwd, no sessionFile |
| `subagent` | { name, madness } |  | How the child runs as a subagent; only the connection of an agent that is no subagent itself may start one |
| `background` | boolean |  | A subagent that outlives its parent |

### `agent_attach`

Follows an agent; at the full level the answer carries the snapshot and the stream continues after it. → { agent, snapshot? }

| Field | Type | Required | Description |
|---|---|---|---|
| `agent` | string | yes | The agent id |
| `level` | `"full"` \| `"summary"` | yes | full: snapshot and live stream; summary: summaries only |

### `agent_detach`

Stops following an agent; it keeps running. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `agent` | string | yes | The agent id |

### `agent_background`

Moves a subagent's agent into the background: it outlives its caller. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `agent` | string | yes | The subagent's agent id |

### `agent_close`

Stops an agent; its session stays. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `agent` | string | yes | The agent id |

### `files_list`

Lists a directory. → { path, items }

| Field | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | A directory under the hub user's home |

### `dirs_list`

The directories in a directory, by name, each with hasChildren (it holds directories itself), for choosing where a session starts. → { path, parent, home, dirs }

| Field | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | A directory of the hub's machine: absolute, ~ or ~/… |
| `hidden` | boolean |  | Directories whose names start with a dot too |

### `files_get`

Reads a piece of a file: at most 256 KB from offset, with the file's size and modification time (ms) at the read; an offset at or past the end answers no bytes. A file comes in pieces, never in one frame. → { path, offset, size, modified, base64 }

| Field | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | A file under the hub user's home, its temporary directory or /tmp |
| `offset` | integer | yes | The first byte of the piece |
| `length` | integer | yes | At most this many bytes (never more than 256 KB) |

### `files_put`

Writes a file (directories are created). → { path }

| Field | Type | Required | Description |
|---|---|---|---|
| `path` | string | yes | A file under the hub user's home |
| `base64` | string | yes | The content |

### `theme_get`

A theme's colors as hex for clients that draw it themselves, with the names of the themes there are. → { name, appearance, colors, names }

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string |  | A theme name; dark when absent or unknown |

### `attachments_put`

A file the operator hands to a session (pasted, dropped, shared, picked), kept with its attachments by content (~/.harness/hub/attachments/<session>/<sha256>.<ext>). → { path }

| Field | Type | Required | Description |
|---|---|---|---|
| `session` | string | yes | The session's id |
| `name` | string | yes | The file's name (its extension is kept) |
| `base64` | string | yes |  |

### `client_active`

This window is the one the operator works in now: what the machine's browser sends to a session comes to it. → {}

No fields.

### `browser_item_get`

A file the machine's browser sent, kept by the hub ten minutes. → { name, mime, base64 }

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | yes | The file's id in browser_sent |

### `browser_item_attach`

A file the machine's browser sent, put with a session's attachments on this hub. → { path }

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | yes | The file's id in browser_sent |
| `session` | string | yes | The session's id |

### `workspace_get`

The user's workspace on this hub: its entries in order — tabs (kind session: session, file, directory, seen, draft) and the separators between their blocks (kind separator: id, name: a named one is kept) —, its revision, and the sessions whose draft is open in a prompt editor. → { revision, entries, editing }

No fields.

### `workspace_change`

Changes the tabs and their blocks as meant: defined on any state, never a conflict; a change of nothing writes nothing. → { revision, entries, editing }

| Field | Type | Required | Description |
|---|---|---|---|
| `changes` | { kind, tab, after } \| { kind, sessionId } \| { kind, sessionId, tab } \| { kind, sessionId, after } \| { kind, id, before } \| { kind, id, name } \| { kind, sessionId, seen }[] | yes | The changes in order (workspace-changes.ts): open (after an entry's id, null first, absent the end of the first block), close, replace, move (after an entry's id: after a separator, first in its block), separate (a new separator of this id before a session: a new block from it), name (a separator's name, its whitespace one space, trimmed; empty or absent clears it), seen (the larger wins); after each, a named separator stays, and an unnamed one at the start or the end, after another (the upper stays) or next to a named one goes |

### `workspace_draft_set`

A session's draft, written over the text it was made from (another text there: conflict; open in a prompt editor: draft_locked): the session joins the tabs (at the end of the first block) when it differs from a new one, and leaves them when it does not and has no message on disk. → { revision, entries, editing }

| Field | Type | Required | Description |
|---|---|---|---|
| `tab` | any | yes | { sessionId, sessionFile, cwd } |
| `text` | string | yes | The message being written |
| `base` | string | yes | The draft's text this one was made from: another text on the hub now is refused (conflict) |
| `keep` | boolean | yes | The session differs from a new one besides its draft (a message, a name, a place other than the end of the first block) |

### `transcribe`

Speech to text on the hub with its user's OpenAI login (gpt-4o-transcribe). → { text }

| Field | Type | Required | Description |
|---|---|---|---|
| `base64` | string | yes | The recording |
| `mime` | string | yes | Its type, e.g. audio/webm |

### `logs_tail`

The last day's log of every source (the hub, its agents, the clients), merged by time, newest last, as lines. → { lines }

| Field | Type | Required | Description |
|---|---|---|---|
| `lines` | integer |  |  |

### `logs_put`

A client's log records, kept with the hub's under their source (the hub adds the connection and the device). → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `records` | any[] | yes |  |

### `terminal_open`

Shows a session's terminal to this client: a shell in its directory on this hub, started at the first show (and again after it exited); the stream follows as terminal_output, terminal_resize and terminal_exit events. → { screen, seq } (its screen with history as ANSI; seq: the last event of its stream it includes)

| Field | Type | Required | Description |
|---|---|---|---|
| `session` | string | yes | The session's id |
| `cwd` | string | yes | Its directory |
| `cols` | integer | yes |  |
| `rows` | integer | yes |  |

### `terminal_input`

Input to a session's terminal. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `session` | string | yes |  |
| `data` | string | yes | Bytes for the shell, as a terminal sends them |

### `terminal_resize`

The terminal's size (the last client's wins). → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `session` | string | yes |  |
| `cols` | integer | yes |  |
| `rows` | integer | yes |  |

### `terminal_detach`

Hides the terminal from this client; the shell runs on. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `session` | string | yes |  |

### `tty_open`

Shows a task in a terminal to this client: its screen as it is, then its changes as tty events; its input goes to its agent (harness_task_send), its size is the task's. → { screen, seq, cols, rows, exited? } (its screen with history as ANSI; seq: the last change it includes; exited: its program's code once it ended)

| Field | Type | Required | Description |
|---|---|---|---|
| `agent` | string | yes | The agent whose task it is |
| `task` | string | yes | The task's id (t3) |

### `tty_detach`

Hides a task's terminal from this client; its program runs on. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `agent` | string | yes |  |
| `task` | string | yes |  |

### `editor_open`

→ { screen, seq } as terminal_open. Writes a session's draft in an editor ($HARNESS_EDITOR on the hub, else the bundle's micro) in a terminal `prompt:<session>` (terminal_input, terminal_resize, terminal_detach and terminal_output as a session's terminal); open already, it shows as it is. When the editor exits the file's text comes as editor_closed. → { screen }

| Field | Type | Required | Description |
|---|---|---|---|
| `session` | string | yes | The session's id |
| `cwd` | string | yes | Its directory |
| `text` | string | yes | The draft as it is |
| `cols` | integer | yes |  |
| `rows` | integer | yes |  |

### `hub_restart`

Stops every agent and its processes and starts the hub again (its own user only): a client holding it restarts it in its process, a service exits for its supervisor to start it. Clients reconnect. → {}

No fields.

### `update_start`

Updates harness in the hub's configuration, by the recipe its package declares: bump and build in the background, while the agents work; hub_status `updateRun` follows it. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `from` | `"bump"` \| `"build"` |  | build: a failed build again (default bump) |

### `update_cancel`

Before the switch: stops what runs and puts the configuration's lock back as it was. → {}

No fields.

### `update_apply`

Stops the hub's agents, then the update is applied: harness, its hub and windows restart. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `what` | `"switch"` \| `"rollback"` | yes | switch: to the prepared update; rollback: to the configuration as it was before the last one |
| `terminal` | boolean | yes | The asking window runs it in its terminal and starts again; false: the hub starts it apart from itself (a password cannot be asked) |

### `settings_get`

The hub's own settings (the catalog's hub group: settings-catalog.ts), a secret's masked. → { settings }

No fields.

### `settings_apply`

Changes of the hub's own settings an agent's tool makes, each over the value of its revision: an outcome per change (applied, conflict with the value now, refused with why), the others applied whatever one's. → { outcomes }

| Field | Type | Required | Description |
|---|---|---|---|
| `changes` | { key, group, value, ifRevision }[] | yes | Changes of the hub's group, hub.network among them |

### `settings_changed`

An agent wrote settings of a group it writes itself: every client gets the settings event, every agent harness_settings. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `group` | `"defaults"` \| `"agents"` \| `"magic-context"` | yes | The group the agent wrote |
| `keys` | string[] | yes | The keys it wrote |

### `session_client_settings_get`

For an agent's connection only: the interface settings of the client its session's operator's last message came from, asked of that client (client_settings_get); gone, not_found. → { client, values }

No fields.

### `session_client_settings_set`

For an agent's connection only: changes of that client's interface settings, applied by it over the current values (client_settings_apply); gone, not_found. → { client, outcomes }

| Field | Type | Required | Description |
|---|---|---|---|
| `changes` | { key, group, value, ifRevision }[] | yes | Changes of the client group |

### `client_state_get`

A file of the store of the web client on this connection, which the hub serves (one store per paired device; `local` for this machine's `harness app` window). → { value, revision }

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | `"settings"` \| `"window"` \| `"remotes"` | yes | A file of the client's store |

### `client_state_set`

Writes a file of the store of the web client on this connection. → { revision }

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | `"settings"` \| `"window"` \| `"remotes"` | yes | A file of the client's store |
| `value` | any | yes | Its new content |
| `ifRevision` | string |  | The revision of the content this change was made from: another current one answers conflict |

### `settings_set`

Changes one of the hub's own settings; another key answers invalid_record. → { settings }

| Field | Type | Required | Description |
|---|---|---|---|
| `key` | string | yes | A setting key |
| `value` | any | yes | Its new value; null removes it |
| `ifRevision` | string |  | The revision (settings.ts settingRevision) of the value this change was made from: another current one answers conflict |

### `hub_status`

The hub's status: its network access (settings, where they come from, whether it runs and why not), paired devices and pairing codes, the providers' proxy, keep awake, the agents' language servers, the store of secrets, the MCP servers its windows may lend, the update; what the last `hub` event told, under the same number (seq). → HubStatus

No fields.

### `hub_network_set`

Changes the network access (the user's hub.network setting); refused when the service's configuration sets it. → HubStatus

| Field | Type | Required | Description |
|---|---|---|---|
| `enabled` | boolean |  |  |
| `listen` | string |  | host:port of the HTTP endpoint; off loopback only with proxy |
| `proxy` | boolean |  | Only a TLS proxy in front reaches the port (Fly, tailscale serve, Caddy) |
| `url` | string |  | The address devices use, for pairing links |

### `hub_provider_proxy_set`

Changes the proxy the agents reach their model providers through (the user's agents.proxy setting), at once: on or off always, the address refused when the system's configuration sets it. Answered once every agent has taken it. → HubStatus

| Field | Type | Required | Description |
|---|---|---|---|
| `enabled` | boolean |  |  |
| `url` | string |  | The proxy, its credentials inside: socks5://[user:pass@]host:port, http://[user:pass@]host:port or themakers-proxy+https://<token>@<deployment>; empty removes it |
| `direct` | { add, remove } |  | A host that goes past the proxy, added to the user's list or removed from it: a name, *.name (its subdomains), an address or a network |
| `browser` | boolean |  | The machine's browser goes the same way, at once |
| `webrtc` | boolean |  | Its calls (WebRTC) go the same way too; off, they show the machine's address |

### `permissions_check`

Checks the macOS permissions of the hub's machine again (a hub not on macOS answers its status without them). → HubStatus

No fields.

### `permissions_request`

Asks macOS for a permission of the hub's machine, answered when its dialog closed: the question where macOS asks it still, else its System Settings pane opened there; unsupported on a hub not on macOS. → HubStatus

| Field | Type | Required | Description |
|---|---|---|---|
| `service` | string | yes | The permission: FullDiskAccess, AppManagement, Accessibility, PostEvent, ScreenCapture, ListenEvent, DeveloperTool, Camera, Microphone, Contacts, Calendars, Reminders, Photos, Bluetooth, LocalNetwork, Automation |
| `target` | string |  | The bundle id of an Automation target; none: the Automation of other apps |

### `secrets_check`

Looks at the user's store of secrets again: made when missing, this machine's key added to its recipients, the proxy's credentials moved into it once it has a key, the secrets the hub holds read again. → HubStatus

No fields.

### `device_pair`

A one-time code for a new device, for ten minutes. → { id, code, expires, link? }

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string |  | The device's name; else the one it gives when it pairs |

### `device_rename`

Renames a paired device. → HubStatus

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes |  |
| `to` | string | yes |  |

### `device_revoke`

Revokes a paired device; its connections close at once. → HubStatus

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes |  |

### `browser_open`

Opens the machine's browser for the operator (its hub's browser host), or brings it to the front. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `url` | string |  | Opened in it: a new tab in front in the operator's front window |

### `browser_call`

A model's call on the machine's browser (the browser MCP server's): run a script, show a tab, list the tabs. A caller of this hub's own gets its secrets' values from its agent, and what the script took is kept there ($NAME taken); another hub's caller brings them and gets them back. → { content, secretsTaken? }

| Field | Type | Required | Description |
|---|---|---|---|
| `caller` | string | yes | Who calls: <hub>/<agent>, through other hubs prefixed with theirs; the owner of the tabs it opens |
| `profile` | string |  | A session's own profile directory instead of the machine's browser |
| `op` | `"run"` \| `"show"` \| `"tabs"` | yes |  |
| `tab` | string |  | The caller's own tab (none), active (the operator's), or a tab's id |
| `url` | string |  | Navigate there first |
| `script` | string |  | run: the body of an async function of page and context |
| `secrets` | string[] |  | run: the session's secrets the script fills in or takes, by name |
| `secretValues` | object |  | Their values, from a caller of another hub (a lent browser's); masked in every log |

### `mcp_offer`

A client lends its machine's MCP servers to this hub's sessions (as <server>-on-<machine>) while it is connected. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `machine` | string | yes | The lending machine: <user>@<host> (protocol/machine.ts), its home hub's welcome machine |
| `servers` | { name, description }[] | yes | What it lends; none withdraws |

### `channel_open`

A channel to an MCP server, its messages as chan frames: this machine's (the hub starts it), or a lending client's (the hub opens it there with chan_open). → { channel }

| Field | Type | Required | Description |
|---|---|---|---|
| `machine` | string |  | A lending machine; none: this hub's own |
| `server` | string | yes | The MCP server's name there |
| `caller` | string | yes | Who calls (the server's HARNESS_CALLER) |

### `callback_relay`

A browser's request to a sign-in's loopback listener on the hub's machine, passed on by a window on another machine: a GET there, answered as the listener answered (no listener: not_listening). → { status, headers: { content-type?, location? }, body (base64, up to 1 MB) }

| Field | Type | Required | Description |
|---|---|---|---|
| `host` | `"127.0.0.1"` \| `"localhost"` | yes | The loopback host of the sign-in link's redirect_uri |
| `port` | integer | yes | Its port |
| `target` | string | yes | The browser's request: path and query, starting with / |

## Hub events

### `agents`

The hub's agents changed (one started, exited or moved into the background).

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"agents"` | yes |  |
| `agents` | any | yes | AgentInfo[] |

### `summary`

An agent's summary changed; to a slow client, only the latest of it.

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"summary"` | yes |  |
| `agent` | string | yes |  |
| `summary` | any | yes | AgentSummary: status, mode, title, waiting, tasks, lastOutcome, lastActivity, costUsd, seq (its change's number, the hub's count for the agent: the greater is newer) |

### `agent_exited`

An agent's process ended; told after its last record (its stream ended).

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"agent_exited"` | yes |  |
| `agent` | string | yes |  |
| `code` | integer \| null | yes |  |
| `error` | string |  |  |
| `seq` | integer | yes | The number of its last record |
| `crashed` | string |  | It ended by itself with a signal or an error: why (out of memory, signal <NAME>, exit <code>, or its last word of its end) |

### `journal_appended`

A session's journal gained entries, or is of another generation (to every client but agents): the entries inline when they are small, else the client reads what it lacks (journal_read).

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"journal_appended"` | yes |  |
| `file` | string | yes | The session file |
| `sessionId` | string | yes |  |
| `generation` | string | yes | The journal's generation (another: the client copies it anew) |
| `count` | integer | yes | Its entries now |
| `entries` | { n, line }[] |  | The new entries, when they total 256 KB or less |

### `terminal_output`

Output of a session's terminal this client shows.

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"terminal_output"` | yes |  |
| `session` | string | yes |  |
| `data` | string | yes | Bytes of the shell as text |
| `seq` | integer | yes | Its number in the terminal's stream of output, size and exit |

### `terminal_resize`

A session's terminal took the size a client gave it (the last one's wins).

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"terminal_resize"` | yes |  |
| `session` | string | yes |  |
| `cols` | integer | yes |  |
| `rows` | integer | yes |  |
| `seq` | integer | yes | Its number in the terminal's stream of output, size and exit |

### `terminal_exit`

A session's terminal shell exited; terminal_open starts another.

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"terminal_exit"` | yes |  |
| `session` | string | yes |  |
| `code` | integer | yes |  |
| `seq` | integer | yes | Its number in the terminal's stream of output, size and exit |

### `tty`

A change of a task's terminal this client shows (tty_open).

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"tty"` | yes |  |
| `agent` | string | yes |  |
| `task` | string | yes |  |
| `change` | any | yes | { seq, kind: output, data } \| { seq, kind: resize, cols, rows } \| { seq, kind: exit, code, signal? }: numbered in the task's terminal's stream |

### `editor_closed`

A session's prompt editor exited (to every client of the user).

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"editor_closed"` | yes |  |
| `session` | string | yes |  |
| `text` | string | yes | The file's text: the draft now |

### `client_active`

This window is, or is no longer, the one the operator works in.

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"client_active"` | yes |  |
| `active` | boolean | yes |  |

### `browser_sent`

What the operator sent from the machine's browser, to the window they work in only.

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"browser_sent"` | yes |  |
| `items` | { kind, text } \| { kind, url } \| { kind, id, name, mime, size, cut } \| { kind, id, name }[] | yes |  |

### `hub`

The hub's status changed, whatever of it and whoever changed it: the whole of it, under its next number (seq: the greater is newer).

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"hub"` | yes |  |
| `status` | any | yes | HubStatus |

### `workspace`

The workspace changed: a tab opened, moved, closed, seen; a block made or gone; a draft written; a prompt editor opened or closed.

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"workspace"` | yes |  |
| `workspace` | any | yes | { revision, entries, editing } |

### `settings`

Settings an agent writes itself changed (settings_changed): what shows them reads them again.

| Field | Type | Required | Description |
|---|---|---|---|
| `ev` | `"settings"` | yes |  |
| `group` | string | yes | defaults, agents or magic-context |
| `keys` | string[] | yes |  |
