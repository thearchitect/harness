// Schemas of the protocols: what a client may send (hub frames, the arguments of each control
// operation, harness's HAP requests) and what it receives (hub frames and events, harness's HAP
// events). Every endpoint checks its input here before acting on it (a hub checks every client
// frame, the agent every HAP request); pi's own RPC commands are checked by pi. Dispatch is by the
// discriminant (`k`, `op`, `type`), so an error names the one shape it broke. The descriptions are
// the protocol reference (gen-reference.ts writes docs/protocol/reference/ from them).

import { Type, type TSchema } from "typebox";
import { Value } from "typebox/value";
import type { HapRequestType } from "./hap.ts";
import type { HubOp } from "./hub.ts";

const Str = (description?: string) => Type.String(description !== undefined ? { description } : {});
const Int = (description?: string) => Type.Integer({ minimum: 0, ...(description !== undefined ? { description } : {}) });
const Empty = Type.Object({});
const Opt = <T extends TSchema>(schema: T) => Type.Optional(schema);
const Any = (description: string) => Type.Unknown({ description });
const Obj = <P extends Record<string, TSchema>>(properties: P, description: string) => Type.Object(properties, { description });
/** A tab as a workspace change names it. */
const TAB_REF = Type.Object({ sessionId: Str(), sessionFile: Str(), cwd: Str() });

/* ----- client → hub ----- */

export const FRAME_SCHEMAS = {
  hello: Obj(
    {
      k: Type.Literal("hello"),
      protocol: Type.Integer({ description: "PROTOCOL_VERSION of the client (version.ts)" }),
      client: Str("What the client is: tui, app, test"),
      machine: Opt(Str("The client's machine, <user>@<host> (protocol/machine.ts): required on the unix socket and over SSH; a device may omit it (its name is taken)")),
      token: Opt(Str("A device token on the network endpoint; none on local endpoints")),
      capabilities: Opt(Type.Array(Str(), { description: "What the client can draw besides typed data: component-bridge" })),
    },
    "The first frame of a connection; answered with welcome or refused.",
  ),
  req: Obj(
    {
      k: Type.Literal("req"),
      id: Str("Chosen by the client; the res frame carries it back"),
      op: Str("A control operation (see Operations)"),
      args: Any("The operation's arguments"),
    },
    "A control operation; answered with one res frame of the same id.",
  ),
  hap: Obj(
    {
      k: Type.Literal("hap"),
      agent: Str("The agent id"),
      rec: Type.Object({ type: Str("A pi RPC command or a harness request") }, { description: "The HAP record for the agent" }),
    },
    "A HAP record for an agent; requests are answered by the agent with the same id.",
  ),
  chan: Obj({ k: Type.Literal("chan"), id: Str("The channel"), data: Str("One message (an MCP server's JSON-RPC message)") }, "A message of a channel: channel_open's, or one the hub opened with chan_open."),
  chan_end: Obj(
    { k: Type.Literal("chan_end"), id: Str("The channel"), error: Opt(Str("Why this side could not go on")) },
    "This side of a channel ends, after its last message; the other side ends its own.",
  ),
  answer: Obj(
    {
      k: Type.Literal("answer"),
      id: Str("The ask's id"),
      ok: Type.Boolean(),
      data: Opt(Any("client_settings_get: { values }; client_settings_apply: { outcomes }")),
      error: Opt(Str("Why the client could not")),
    },
    "The answer to the hub's ask of the same id.",
  ),
} as const;

/** A change of a setting, made from the value of its revision. */
const SettingChangeSchema = Type.Object({
  key: Str("The setting's key (settings-catalog.ts)"),
  group: Opt(Str("Its group, where the key is in several")),
  value: Any("Its new value; absent removes it"),
  ifRevision: Str("The revision (settings.ts settingRevision) of the value this change was made from: another current one is a conflict"),
});

const McpOffer = Type.Object({ name: Str(), description: Str() });

const Mode = Type.Union([Type.Literal("plan"), Type.Literal("build")], { description: "The run's mode" });

const Level = Type.Union([Type.Literal("full"), Type.Literal("summary")], { description: "full: snapshot and live stream; summary: summaries only" });

export const OP_SCHEMAS: Record<HubOp, TSchema> = {
  sessions_list: Obj(
    { cwd: Opt(Str("Only sessions of this directory")) },
    "Sessions stored on the hub, newest first, with the agent serving each, its journal's generation and count of entries (what a client copied is current when both are the same), its file's mtime and whether it is a subagent's. → { sessions }",
  ),
  journal_read: Obj(
    {
      file: Str("A session file from sessions_list, or a running agent's"),
      generation: Str("The journal's generation the client copies (sessions_list, journal_appended, a snapshot's journal); empty when it knows none"),
      from: Type.Integer({ description: "The first entry's number (the file's line, 1 the first after the header)" }),
      to: Type.Integer({ description: "The number after the last" }),
      limit: Opt(
        Type.Object(
          {
            entries: Type.Integer({ minimum: 1, description: "At most this many entries" }),
            bytes: Type.Integer({ minimum: 1, description: "At most these many bytes of lines (at least one entry, however large)" }),
          },
          { description: "The page the client asks for; the hub's own limits (2000 entries, 8 MB) when absent, and never more than them" },
        ),
      ),
    },
    "A session journal's entries by number, as its file holds them (each line as it is), at most the client's limit and never more than 2000 or 8 MB (at least one) an answer; next, the number of the first entry of the range not read, absent when the range was read whole: the client asks again for the rest. Another generation than the one named is the error generation_changed naming the file's. → { generation, count, entries: [{ n, line }], next? }",
  ),
  output_lines: Obj(
    {
      session: Str("The session whose command it is (its id; a subagent's own session for its tasks)"),
      ref: Str("The command in that session: a task (t12) or a bash call (b57)"),
      from: Type.Union([Type.Integer({ minimum: 1, description: "The lines numbered from it on" }), Type.Literal("end", { description: "The last lines" })], { description: "Where the lines start: a line's number, or the command's end" }),
      count: Type.Integer({ minimum: 1, description: "At most this many lines from `from` on (from the end: the last this many)" }),
      before: Opt(Int("With a number in from: up to this many lines before it too")),
    },
    "A command's output by line, from its session's store, running or not and its agent up or not: the lines a window shows (stdout, stderr, file, each played as a terminal's line shows it, a line over the store's piece in its pieces), each with its number, its time since the command started (ms) and its channel. At most 2000 lines or 1 MB of text (at least one line), those from `from` on first. from–to (to exclusive): the numbers the answer holds every line of; end: the number after the command's last line; total: its lines on those channels. not_found when its output is not kept; a task in a terminal is refused (its screen is its output). → { lines: [{ n, ms, channel, path?, text }], from, to, end, total }",
  ),
  agents_list: Obj({}, "The agents running on the hub with their summaries. → { agents }"),
  docs_list: Obj({}, "harness's documents of the hub's bundle, for the operator's help: index.md first, then by path. → { docs: [{ path, title }] }"),
  docs_read: Obj({ path: Str("A document's path within docs/, as docs_list gives it") }, "One document whole (up to 256 KB); not_found for anything but a .md within docs/. → { path, title, text }"),
  session_new: Obj(
    { cwd: Str("The session's directory; ~ is the hub user's home") },
    "A new session's id, at once, before any agent: its tab opens on it and its agent starts on it (agent_start sessionId). → { sessionId, cwd }",
  ),
  session_fork: Obj(
    {
      sessionFile: Str("The stored session to fork, from sessions_list"),
      cwd: Str("The folder the fork works in; ~ is the hub user's home; it must exist"),
    },
    "The session forked into another folder by the library (as pi --fork): a new session with its whole history, the original kept as it was; its agent starts on it (agent_start sessionFile). → { sessionId, sessionFile, cwd }",
  ),
  agent_start: Obj(
    {
      cwd: Opt(Str("A new session's directory; ~ is the hub user's home; none with sessionFile (a stored session's is its header's)")),
      sessionFile: Opt(Str("Open this stored session, in its header's directory; with no cwd")),
      sessionId: Opt(Str("A new session's id (session_new's); with cwd, no sessionFile")),
      subagent: Opt(
        Obj(
          {
            name: Str("Its name in the agent's session"),
            madness: Type.Boolean(),
          },
          "How the child runs as a subagent; only the connection of an agent that is no subagent itself may start one",
        ),
      ),
      background: Opt(Type.Boolean({ description: "A subagent that outlives its parent" })),
    },
    "Starts an agent on a stored session (sessionFile) or a new one (cwd), or returns the one serving the session already. → { agent }",
  ),
  agent_attach: Obj({ agent: Str("The agent id"), level: Level }, "Follows an agent; at the full level the answer carries the snapshot and the stream continues after it. → { agent, snapshot? }"),
  agent_detach: Obj({ agent: Str("The agent id") }, "Stops following an agent; it keeps running. → {}"),
  agent_background: Obj({ agent: Str("The subagent's agent id") }, "Moves a subagent's agent into the background: it outlives its caller. → {}"),
  agent_close: Obj({ agent: Str("The agent id") }, "Stops an agent; its session stays. → {}"),
  files_list: Obj({ path: Str("A directory under the hub user's home") }, "Lists a directory. → { path, items }"),
  dirs_list: Obj(
    { path: Str("A directory of the hub's machine: absolute, ~ or ~/…"), hidden: Opt(Type.Boolean({ description: "Directories whose names start with a dot too" })) },
    "The directories in a directory, by name, each with hasChildren (it holds directories itself), for choosing where a session starts. → { path, parent, home, dirs }",
  ),
  files_get: Obj(
    {
      path: Str("A file under the hub user's home, its temporary directory or /tmp"),
      offset: Type.Integer({ minimum: 0, description: "The first byte of the piece" }),
      length: Type.Integer({ minimum: 0, description: "At most this many bytes (never more than 256 KB)" }),
    },
    "Reads a piece of a file: at most 256 KB from offset, with the file's size and modification time (ms) at the read; an offset at or past the end answers no bytes. A file comes in pieces, never in one frame. → { path, offset, size, modified, base64 }",
  ),
  files_put: Obj({ path: Str("A file under the hub user's home"), base64: Str("The content") }, "Writes a file (directories are created). → { path }"),
  theme_get: Obj({ name: Opt(Str("A theme name; dark when absent or unknown")) }, "A theme's colors as hex for clients that draw it themselves, with the names of the themes there are. → { name, appearance, colors, names }"),
  attachments_put: Obj(
    { session: Str("The session's id"), name: Str("The file's name (its extension is kept)"), base64: Str() },
    "A file the operator hands to a session (pasted, dropped, shared, picked), kept with its attachments by content (~/.harness/hub/attachments/<session>/<sha256>.<ext>). → { path }",
  ),
  client_active: Obj({}, "This window is the one the operator works in now: what the machine's browser sends to a session comes to it. → {}"),
  browser_item_get: Obj({ id: Str("The file's id in browser_sent") }, "A file the machine's browser sent, kept by the hub ten minutes. → { name, mime, base64 }"),
  browser_item_attach: Obj(
    { id: Str("The file's id in browser_sent"), session: Str("The session's id") },
    "A file the machine's browser sent, put with a session's attachments on this hub. → { path }",
  ),
  workspace_get: Obj(
    {},
    "The user's workspace on this hub: its entries in order — tabs (kind session: session, file, directory, seen, draft) and the separators between their blocks (kind separator: id, name: a named one is kept) —, its revision, and the sessions whose draft is open in a prompt editor. → { revision, entries, editing }",
  ),
  workspace_change: Obj(
    {
      changes: Type.Array(
        Type.Union([
          Type.Object({ kind: Type.Literal("open"), tab: TAB_REF, after: Opt(Type.Union([Str(), Type.Null()])) }),
          Type.Object({ kind: Type.Literal("close"), sessionId: Str() }),
          Type.Object({ kind: Type.Literal("replace"), sessionId: Str(), tab: TAB_REF }),
          Type.Object({ kind: Type.Literal("move"), sessionId: Str(), after: Type.Union([Str(), Type.Null()]) }),
          Type.Object({ kind: Type.Literal("separate"), id: Str(), before: Str() }),
          Type.Object({ kind: Type.Literal("name"), id: Str(), name: Opt(Str()) }),
          Type.Object({ kind: Type.Literal("seen"), sessionId: Str(), seen: Type.Number() }),
        ]),
        {
          description:
            "The changes in order (workspace-changes.ts): open (after an entry's id, null first, absent the end of the first block), close, replace, move (after an entry's id: after a separator, first in its block), separate (a new separator of this id before a session: a new block from it), name (a separator's name, its whitespace one space, trimmed; empty or absent clears it), seen (the larger wins); after each, a named separator stays, and an unnamed one at the start or the end, after another (the upper stays) or next to a named one goes",
        },
      ),
    },
    "Changes the tabs and their blocks as meant: defined on any state, never a conflict; a change of nothing writes nothing. → { revision, entries, editing }",
  ),
  workspace_draft_set: Obj(
    {
      tab: Any("{ sessionId, sessionFile, cwd }"),
      text: Str("The message being written"),
      base: Str("The draft's text this one was made from: another text on the hub now is refused (conflict)"),
      keep: Type.Boolean({ description: "The session differs from a new one besides its draft (a message, a name, a place other than the end of the first block)" }),
    },
    "A session's draft, written over the text it was made from (another text there: conflict; open in a prompt editor: draft_locked): the session joins the tabs (at the end of the first block) when it differs from a new one, and leaves them when it does not and has no message on disk. → { revision, entries, editing }",
  ),
  transcribe: Obj({ base64: Str("The recording"), mime: Str("Its type, e.g. audio/webm") }, "Speech to text on the hub with its user's OpenAI login (gpt-4o-transcribe). → { text }"),
  logs_tail: Obj({ lines: Opt(Type.Integer({ minimum: 1, maximum: 2000 })) }, "The last day's log of every source (the hub, its agents, the clients), merged by time, newest last, as lines. → { lines }"),
  logs_put: Obj(
    { records: Type.Array(Any("{ at, level, source: tui | app, event, … }"), { maxItems: 5000 }) },
    "A client's log records, kept with the hub's under their source (the hub adds the connection and the device). → {}",
  ),
  terminal_open: Obj(
    { session: Str("The session's id"), cwd: Str("Its directory"), cols: Int(), rows: Int() },
    "Shows a session's terminal to this client: a shell in its directory on this hub, started at the first show (and again after it exited); the stream follows as terminal_output, terminal_resize and terminal_exit events. → { screen, seq } (its screen with history as ANSI; seq: the last event of its stream it includes)",
  ),
  terminal_input: Obj({ session: Str(), data: Str("Bytes for the shell, as a terminal sends them") }, "Input to a session's terminal. → {}"),
  terminal_resize: Obj({ session: Str(), cols: Int(), rows: Int() }, "The terminal's size (the last client's wins). → {}"),
  terminal_detach: Obj({ session: Str() }, "Hides the terminal from this client; the shell runs on. → {}"),
  tty_open: Obj(
    { agent: Str("The agent whose task it is"), task: Str("The task's id (t3)") },
    "Shows a task in a terminal to this client: its screen as it is, then its changes as tty events; its input goes to its agent (harness_task_send), its size is the task's. → { screen, seq, cols, rows, exited? } (its screen with history as ANSI; seq: the last change it includes; exited: its program's code once it ended)",
  ),
  tty_detach: Obj({ agent: Str(), task: Str() }, "Hides a task's terminal from this client; its program runs on. → {}"),
  editor_open: Obj(
    { session: Str("The session's id"), cwd: Str("Its directory"), text: Str("The draft as it is"), cols: Int(), rows: Int() },
    "→ { screen, seq } as terminal_open. Writes a session's draft in an editor ($HARNESS_EDITOR on the hub, else the bundle's micro) in a terminal `prompt:<session>` (terminal_input, terminal_resize, terminal_detach and terminal_output as a session's terminal); open already, it shows as it is. When the editor exits the file's text comes as editor_closed. → { screen }",
  ),
  hub_restart: Obj({}, "Stops every agent and its processes and starts the hub again (its own user only): a client holding it restarts it in its process, a service exits for its supervisor to start it. Clients reconnect. → {}"),
  update_start: Obj(
    { from: Opt(Type.Union([Type.Literal("bump"), Type.Literal("build")], { description: "build: a failed build again (default bump)" })) },
    "Updates harness in the hub's configuration, by the recipe its package declares: bump and build in the background, while the agents work; hub_status `updateRun` follows it. → {}",
  ),
  update_cancel: Obj({}, "Before the switch: stops what runs and puts the configuration's lock back as it was. → {}"),
  update_apply: Obj(
    {
      what: Type.Union([Type.Literal("switch"), Type.Literal("rollback")], { description: "switch: to the prepared update; rollback: to the configuration as it was before the last one" }),
      terminal: Type.Boolean({ description: "The asking window runs it in its terminal and starts again; false: the hub starts it apart from itself (a password cannot be asked)" }),
    },
    "Stops the hub's agents, then the update is applied: harness, its hub and windows restart. → {}",
  ),
  settings_get: Obj({}, "The hub's own settings (the catalog's hub group: settings-catalog.ts), a secret's masked. → { settings }"),
  settings_apply: Obj(
    { changes: Type.Array(SettingChangeSchema, { description: "Changes of the hub's group, hub.network among them" }) },
    "Changes of the hub's own settings an agent's tool makes, each over the value of its revision: an outcome per change (applied, conflict with the value now, refused with why), the others applied whatever one's. → { outcomes }",
  ),
  settings_changed: Obj(
    {
      group: Type.Union([Type.Literal("defaults"), Type.Literal("agents"), Type.Literal("magic-context")], { description: "The group the agent wrote" }),
      keys: Type.Array(Str(), { description: "The keys it wrote" }),
    },
    "An agent wrote settings of a group it writes itself: every client gets the settings event, every agent harness_settings. → {}",
  ),
  session_client_settings_get: Obj(
    {},
    "For an agent's connection only: the interface settings of the client its session's operator's last message came from, asked of that client (client_settings_get); gone, not_found. → { client, values }",
  ),
  session_client_settings_set: Obj(
    { changes: Type.Array(SettingChangeSchema, { description: "Changes of the client group" }) },
    "For an agent's connection only: changes of that client's interface settings, applied by it over the current values (client_settings_apply); gone, not_found. → { client, outcomes }",
  ),
  client_state_get: Obj(
    { file: Type.Union([Type.Literal("settings"), Type.Literal("window"), Type.Literal("remotes")], { description: "A file of the client's store" }) },
    "A file of the store of the web client on this connection, which the hub serves (one store per paired device; `local` for this machine's `harness app` window). → { value, revision }",
  ),
  client_state_set: Obj(
    {
      file: Type.Union([Type.Literal("settings"), Type.Literal("window"), Type.Literal("remotes")], { description: "A file of the client's store" }),
      value: Any("Its new content"),
      ifRevision: Opt(Str("The revision of the content this change was made from: another current one answers conflict")),
    },
    "Writes a file of the store of the web client on this connection. → { revision }",
  ),
  settings_set: Obj(
    {
      key: Str("A setting key"),
      value: Any("Its new value; null removes it"),
      ifRevision: Opt(Str("The revision (settings.ts settingRevision) of the value this change was made from: another current one answers conflict")),
    },
    "Changes one of the hub's own settings; another key answers invalid_record. → { settings }",
  ),
  hub_status: Obj({}, "The hub's status: its network access (settings, where they come from, whether it runs and why not), paired devices and pairing codes, the providers' proxy, keep awake, the agents' language servers, the store of secrets, the MCP servers its windows may lend, the update; what the last `hub` event told, under the same number (seq). → HubStatus"),
  hub_network_set: Obj(
    {
      enabled: Opt(Type.Boolean()),
      listen: Opt(Str("host:port of the HTTP endpoint; off loopback only with proxy")),
      proxy: Opt(Type.Boolean({ description: "Only a TLS proxy in front reaches the port (Fly, tailscale serve, Caddy)" })),
      url: Opt(Str("The address devices use, for pairing links")),
    },
    "Changes the network access (the user's hub.network setting); refused when the service's configuration sets it. → HubStatus",
  ),
  hub_provider_proxy_set: Obj(
    {
      enabled: Opt(Type.Boolean()),
      url: Opt(Str("The proxy, its credentials inside: socks5://[user:pass@]host:port, http://[user:pass@]host:port or themakers-proxy+https://<token>@<deployment>; empty removes it")),
      direct: Opt(
        Obj({ add: Opt(Str()), remove: Opt(Str()) }, "A host that goes past the proxy, added to the user's list or removed from it: a name, *.name (its subdomains), an address or a network"),
      ),
      browser: Opt(Type.Boolean({ description: "The machine's browser goes the same way, at once" })),
      webrtc: Opt(Type.Boolean({ description: "Its calls (WebRTC) go the same way too; off, they show the machine's address" })),
    },
    "Changes the proxy the agents reach their model providers through (the user's agents.proxy setting), at once: on or off always, the address refused when the system's configuration sets it. Answered once every agent has taken it. → HubStatus",
  ),
  permissions_check: Obj({}, "Checks the macOS permissions of the hub's machine again (a hub not on macOS answers its status without them). → HubStatus"),
  permissions_request: Obj(
    {
      service: Str("The permission: FullDiskAccess, AppManagement, Accessibility, PostEvent, ScreenCapture, ListenEvent, DeveloperTool, Camera, Microphone, Contacts, Calendars, Reminders, Photos, Bluetooth, LocalNetwork, Automation"),
      target: Opt(Str("The bundle id of an Automation target; none: the Automation of other apps")),
    },
    "Asks macOS for a permission of the hub's machine, answered when its dialog closed: the question where macOS asks it still, else its System Settings pane opened there; unsupported on a hub not on macOS. → HubStatus",
  ),
  secrets_check: Obj(
    {},
    "Looks at the user's store of secrets again: made when missing, this machine's key added to its recipients, the proxy's credentials moved into it once it has a key, the secrets the hub holds read again. → HubStatus",
  ),
  device_pair: Obj({ name: Opt(Str("The device's name; else the one it gives when it pairs")) }, "A one-time code for a new device, for ten minutes. → { id, code, expires, link? }"),
  device_rename: Obj({ name: Str(), to: Str() }, "Renames a paired device. → HubStatus"),
  device_revoke: Obj({ name: Str() }, "Revokes a paired device; its connections close at once. → HubStatus"),
  browser_open: Obj(
    { url: Opt(Str("Opened in it: a new tab in front in the operator's front window")) },
    "Opens the machine's browser for the operator (its hub's browser host), or brings it to the front. → {}",
  ),
  browser_call: Obj(
    {
      caller: Str("Who calls: <hub>/<agent>, through other hubs prefixed with theirs; the owner of the tabs it opens"),
      profile: Opt(Str("A session's own profile directory instead of the machine's browser")),
      op: Type.Union([Type.Literal("run"), Type.Literal("show"), Type.Literal("tabs")]),
      tab: Opt(Str("The caller's own tab (none), active (the operator's), or a tab's id")),
      url: Opt(Str("Navigate there first")),
      script: Opt(Str("run: the body of an async function of page and context")),
      secrets: Opt(Type.Array(Str(), { description: "run: the session's secrets the script fills in or takes, by name" })),
      secretValues: Opt(Type.Record(Type.String(), Type.String(), { description: "Their values, from a caller of another hub (a lent browser's); masked in every log" })),
    },
    "A model's call on the machine's browser (the browser MCP server's): run a script, show a tab, list the tabs. A caller of this hub's own gets its secrets' values from its agent, and what the script took is kept there ($NAME taken); another hub's caller brings them and gets them back. → { content, secretsTaken? }",
  ),
  mcp_offer: Obj(
    { machine: Str("The lending machine: <user>@<host> (protocol/machine.ts), its home hub's welcome machine"), servers: Type.Array(McpOffer, { description: "What it lends; none withdraws" }) },
    "A client lends its machine's MCP servers to this hub's sessions (as <server>-on-<machine>) while it is connected. → {}",
  ),
  channel_open: Obj(
    { machine: Opt(Str("A lending machine; none: this hub's own")), server: Str("The MCP server's name there"), caller: Str("Who calls (the server's HARNESS_CALLER)") },
    "A channel to an MCP server, its messages as chan frames: this machine's (the hub starts it), or a lending client's (the hub opens it there with chan_open). → { channel }",
  ),
  callback_relay: Obj(
    {
      host: Type.Union([Type.Literal("127.0.0.1"), Type.Literal("localhost")], { description: "The loopback host of the sign-in link's redirect_uri" }),
      port: Type.Integer({ minimum: 1, maximum: 65535, description: "Its port" }),
      target: Str("The browser's request: path and query, starting with /"),
    },
    "A browser's request to a sign-in's loopback listener on the hub's machine, passed on by a window on another machine: a GET there, answered as the listener answered (no listener: not_listening). → { status, headers: { content-type?, location? }, body (base64, up to 1 MB) }",
  ),
};

const Image = Type.Object({ type: Type.Literal("image"), data: Str("base64"), mimeType: Str() });
const Request = <P extends Record<string, TSchema>>(type: HapRequestType, properties: P, description: string) =>
  Type.Object(
    {
      type: Type.Literal(type),
      id: Str("Chosen by the client; harness_response carries it back"),
      client: Opt(Str("Set by the hub as it passes the request on: the client's connection it came from")),
      ...properties,
    },
    { description },
  );

export const HAP_REQUEST_SCHEMAS: Record<HapRequestType, TSchema> = {
  harness_snapshot: Request(
    "harness_snapshot",
    {},
    "The agent's state for a client that attaches: its journal (file, generation, count of entries written; the entries are read through the hub: journal_read, journal_appended), the run in flight (a foreground subagent's: lane), the session view, HarnessState, open interactions and components; seq, the last record of the agent's stream it includes (every record of the stream carries its seq: 1, 2, 3… within the agent's process; answers, the log and hub frames do not), rev, the last revision of its whole values it includes (harness_state, harness_session and harness_unwritten carry their rev instead of a seq: the greater is newer), and messages, the messages of its branch.",
  ),
  harness_prompt: Request(
    "harness_prompt",
    {
      text: Str("The message"),
      mode: Opt(Mode),
      images: Opt(Type.Array(Image, { description: "Attached images" })),
      machine: Opt(Str("Set by the hub as it passes the request on: the machine of the operator's connection it came from; from an agent (its subagent's work), that agent's own operator's machine")),
      from: Opt(
        Type.Object(
          { session: Str("The writing session's id: set by the hub from the agent's connection it came over"), name: Str("The writing session's name as it calls itself") },
          { description: "Another session's message (task_send, task_start): dropped by the hub from a client's connection; the agent records it as a harness-message marked with its sender" },
        ),
      ),
    },
    "A message in an explicit mode; steers when a run is on. Answered after pi's preflight with { disposition }.",
  ),
  harness_set: Request(
    "harness_set",
    {
      madness: Opt(Type.Boolean({ description: "Changes without gates" })),
      model: Opt(Str("A model reference (provider/family[:thinking]) to select and follow")),
    },
    "Changes the session's harness state; answered with the new HarnessState.",
  ),
  harness_interrupt: Request("harness_interrupt", { reason: Str("Steered to the model") }, "\"/-\": stops the long calls in flight and steers the reason."),
  harness_interaction_response: Request("harness_interaction_response", { interactionId: Str(), answer: Any("The answer of the interaction's kind") }, "Answers an open interaction; the first answer wins, others get closed: answered."),
  harness_task_stop: Request(
    "harness_task_stop",
    { taskId: Str(), force: Type.Optional(Type.Boolean({ description: "A command stopped already and still running: killed (SIGKILL)" })) },
    "Stops a task: a command's process group (SIGTERM, SIGKILL after a grace), a subagent's run and its tasks.",
  ),
  harness_work_stop: Request("harness_work_stop", {}, "A subagent's work stopped by its agent: its run and every task of it, their ends told to nobody."),
  harness_task_send: Request("harness_task_send", { taskId: Str(), text: Str("A command's stdin as given; a subagent's steering") }, "The operator's text for a running task."),
  harness_complete: Request("harness_complete", { kind: Type.Union([Type.Literal("path"), Type.Literal("file")]), prefix: Str() }, "Completions of paths on the agent's machine."),
  harness_component_input: Request("harness_component_input", { componentId: Str(), data: Str("Keys as the terminal sends them") }, "Keys for a bridged component."),
  harness_component_resize: Request(
    "harness_component_resize",
    { componentId: Str(), width: Type.Integer({ minimum: 1 }), rows: Opt(Type.Integer({ minimum: 1, description: "The client's height for it (the component's terminal.rows)" })) },
    "The size a bridged component is drawn at.",
  ),
  harness_component_mouse: Request(
    "harness_component_mouse",
    {
      componentId: Str(),
      event: Type.Object({
        type: Type.Union(["press", "release", "move", "click", "wheel"].map((value) => Type.Literal(value))),
        button: Type.Union(["left", "middle", "right", "none"].map((value) => Type.Literal(value))),
        x: Type.Integer({ minimum: 0, description: "The column" }),
        y: Type.Integer({ minimum: 0, description: "The line of the component's drawn lines" }),
        wheelDelta: Opt(Type.Integer()),
      }),
    },
    "The pointer over a bridged component: a click, a move, the wheel at a cell.",
  ),
  harness_report: Request("harness_report", {}, "The agent's dependencies report: the bundle, Claude Code, bundled versions. → { text }"),
  harness_login_providers: Request("harness_login_providers", {}, "Providers one can log in to on the agent's machine. → { providers }"),
  harness_login: Request(
    "harness_login",
    { provider: Str(), authType: Type.Union([Type.Literal("oauth"), Type.Literal("api_key")]) },
    "Logs in to a provider on the agent's machine; each step is a `login` interaction; answers when the login is done, or { back: true } when the operator went back from its first step. → { back? }",
  ),
  harness_tree: Request(
    "harness_tree",
    {},
    "The session's tree as the list one moves through (pi's /tree): a row for each user message, answer and summary, depth first, indented where the tree branches. Built by the agent, flat: a long session's tree is as deep as it is long. → { rows: [{ id, depth, line, label?, current }] }",
  ),
  harness_navigate: Request(
    "harness_navigate",
    { entryId: Str() },
    "Moves the session to another point of its tree (pi's /tree; no summary of the branch left behind: context is magic-context's); the session's leaf is another (harness_session): clients draw its branch. → { editorText?, cancelled }",
  ),
  harness_logout: Request("harness_logout", { provider: Str() }, "Removes a provider's stored login on the agent's machine. → {}"),
  harness_secret_give: Request(
    "harness_secret_give",
    { name: Str("The variable it is kept under (A-Z, 0-9, _)"), value: Str("The secret (masked in every log)") },
    "A secret the operator gives the session from a window (the browser's Send as a secret): kept as an ask_secret answer is, under the name or the next free one (_2, _3…). → { name }",
  ),
  harness_mc_get: Request("harness_mc_get", {}, "magic-context's setting of the panel: the historian's model, with whose it is (user, project, default). → { historian }"),
  harness_mc_set: Request(
    "harness_mc_set",
    { setting: Any("{ key: historian, choice: ModelChoice }") },
    "The historian's model into harness's magic-context.jsonc, its comments kept. A model the project's file has is refused. → { historian }",
  ),
  harness_model_select: Request(
    "harness_model_select",
    { choice: Any("ModelChoice: { ref, thinking? } (followed) | { provider, id, thinking? } (exact)") },
    "Selects the session's model with its thinking level: a reference the session follows (resolved again when it opens), or an exact model (the session follows no reference). → { resolved }",
  ),
  harness_favorite: Request(
    "harness_favorite",
    { choice: Any("ModelChoice: the reference or exact model, with the thinking level pinned with it"), on: Type.Boolean() },
    "Adds a model to the user's favorites (pi's enabledModels, as `provider/family[:thinking]` or `provider/id[:thinking]`) or removes it; refused when the project's settings set them. → ModelListing",
  ),
  harness_model_level: Request(
    "harness_model_level",
    { choice: Any("ModelChoice: the reference or exact model, with the thinking level a list sets it to") },
    "Keeps the level a model is chosen at in the model lists (the hub's defaults.json, modelLevels), and a favorite's pinned level with it (unless the project's settings set the favorites); the session's own level stays. → ModelListing",
  ),
  harness_model_default: Request(
    "harness_model_default",
    { choice: Any("ModelChoice: the reference or exact model, with the thinking level new sessions start at") },
    "Makes a model the one new sessions start with (the hub's defaults.json, model: `provider/family[:thinking]` or `provider/id[:thinking]`) and adds it to the favorites (unless the project's settings set them); only this request changes it, but for a home's first choice of a model. → ModelListing",
  ),
  harness_instructions_set: Request(
    "harness_instructions_set",
    { name: Str("one of the current instruction sets") },
    "Chooses the session's instruction set: recorded in it, the session reloads after the run if one goes on; remembered for new sessions (the hub's defaults.json) as madness is, but by a subagent. → {}",
  ),
};

/* ----- hub → client ----- */

export const HUB_FRAME_SCHEMAS = {
  welcome: Obj(
    {
      k: Type.Literal("welcome"),
      protocol: Type.Integer(),
      harness: Str("The hub's harness version"),
      hub: Str("The hub's name"),
      host: Type.Union([Type.Literal("client"), Type.Literal("service")], { description: "Who runs the hub: a client window holding it, or a service (harness hub)" }),
      pid: Type.Integer({ description: "The hub's process" }),
      user: Str("The user the hub (and its agents) run as"),
      hostname: Str("The hub's machine"),
      machine: Str("The hub's machine identity: <user>@<short host> (protocol/machine.ts)"),
    },
    "The answer to hello.",
  ),
  refused: Obj({ k: Type.Literal("refused"), error: Any("{ code, message } (errors.ts)") }, "The connection is refused; the hub closes it."),
  res: Obj({ k: Type.Literal("res"), id: Str(), ok: Type.Boolean(), data: Opt(Any("The operation's result")), error: Opt(Any("{ code, message }")) }, "The answer to a req."),
  evt: Obj({ k: Type.Literal("evt"), event: Any("A hub event (see Hub events)") }, "A hub event."),
  hap: Obj({ k: Type.Literal("hap"), agent: Str(), rec: Any("A HAP record of the agent") }, "A record of an agent this connection follows in full (and answers to its requests)."),
  chan_open: Obj(
    { k: Type.Literal("chan_open"), id: Str("The channel"), server: Str("An MCP server the client's machine lends"), caller: Str("Who calls") },
    "The hub asks a lending client for a channel to an MCP server of its machine; the client opens it on its own hub (channel_open) and passes the messages, or ends it with an error.",
  ),
  chan: Obj({ k: Type.Literal("chan"), id: Str(), data: Str("One message") }, "A message of a channel."),
  chan_end: Obj({ k: Type.Literal("chan_end"), id: Str(), error: Opt(Str("Why")) }, "The hub's side of a channel ends, after its last message."),
  ask: Obj(
    {
      k: Type.Literal("ask"),
      id: Str("The answer frame carries it back"),
      ask: Any("{ op: client_settings_get } | { op: client_settings_apply, changes: [{ key, value, ifRevision }] }"),
    },
    "The hub asks a client something of its own: its interface settings (client_settings_get → { values }), or changes of them applied to its store over the current values (client_settings_apply → { outcomes }); answered with an answer frame.",
  ),
} as const;

export const HUB_EVENT_SCHEMAS = {
  agents: Obj({ ev: Type.Literal("agents"), agents: Any("AgentInfo[]") }, "The hub's agents changed (one started, exited or moved into the background)."),
  summary: Obj({ ev: Type.Literal("summary"), agent: Str(), summary: Any("AgentSummary: status, mode, title, waiting, tasks, lastOutcome, lastActivity, costUsd, seq (its change's number, the hub's count for the agent: the greater is newer)") }, "An agent's summary changed; to a slow client, only the latest of it."),
  agent_exited: Obj(
    { ev: Type.Literal("agent_exited"), agent: Str(), code: Type.Union([Type.Integer(), Type.Null()]), error: Opt(Str()), seq: Int("The number of its last record"), crashed: Opt(Str("It ended by itself with a signal or an error: why (out of memory, signal <NAME>, exit <code>, or its last word of its end)")) },
    "An agent's process ended; told after its last record (its stream ended).",
  ),
  journal_appended: Obj(
    {
      ev: Type.Literal("journal_appended"),
      file: Str("The session file"),
      sessionId: Str(),
      generation: Str("The journal's generation (another: the client copies it anew)"),
      count: Int("Its entries now"),
      entries: Opt(Type.Array(Obj({ n: Int("The entry's number"), line: Str("Its line as the file holds it") }, "An entry"), { description: "The new entries, when they total 256 KB or less" })),
    },
    "A session's journal gained entries, or is of another generation (to every client but agents): the entries inline when they are small, else the client reads what it lacks (journal_read).",
  ),
  terminal_output: Obj(
    { ev: Type.Literal("terminal_output"), session: Str(), data: Str("Bytes of the shell as text"), seq: Int("Its number in the terminal's stream of output, size and exit") },
    "Output of a session's terminal this client shows.",
  ),
  terminal_resize: Obj(
    { ev: Type.Literal("terminal_resize"), session: Str(), cols: Int(), rows: Int(), seq: Int("Its number in the terminal's stream of output, size and exit") },
    "A session's terminal took the size a client gave it (the last one's wins).",
  ),
  terminal_exit: Obj(
    { ev: Type.Literal("terminal_exit"), session: Str(), code: Type.Integer(), seq: Int("Its number in the terminal's stream of output, size and exit") },
    "A session's terminal shell exited; terminal_open starts another.",
  ),
  tty: Obj(
    {
      ev: Type.Literal("tty"),
      agent: Str(),
      task: Str(),
      change: Any("{ seq, kind: output, data } | { seq, kind: resize, cols, rows } | { seq, kind: exit, code, signal? }: numbered in the task's terminal's stream"),
    },
    "A change of a task's terminal this client shows (tty_open).",
  ),
  editor_closed: Obj({ ev: Type.Literal("editor_closed"), session: Str(), text: Str("The file's text: the draft now") }, "A session's prompt editor exited (to every client of the user)."),
  client_active: Obj({ ev: Type.Literal("client_active"), active: Type.Boolean() }, "This window is, or is no longer, the one the operator works in."),
  browser_sent: Obj(
    {
      ev: Type.Literal("browser_sent"),
      items: Type.Array(
        Type.Union([
          Obj({ kind: Type.Literal("text"), text: Str() }, "A text: a selection"),
          Obj({ kind: Type.Literal("url"), url: Str() }, "An address: a link's, a page's"),
          Obj(
            { kind: Type.Literal("file"), id: Str(), name: Str(), mime: Str(), size: Type.Number(), cut: Opt(Type.Boolean({ description: "The page was longer than a picture holds" })) },
            "A file kept by the hub ten minutes: browser_item_get, browser_item_attach",
          ),
          Obj({ kind: Type.Literal("secret"), id: Str(), name: Str("The name suggested") }, "A secret, its value kept like a file's: given to the session's agent (harness_secret_give)"),
        ]),
      ),
    },
    "What the operator sent from the machine's browser, to the window they work in only.",
  ),
  hub: Obj({ ev: Type.Literal("hub"), status: Any("HubStatus") }, "The hub's status changed, whatever of it and whoever changed it: the whole of it, under its next number (seq: the greater is newer)."),
  workspace: Obj(
    { ev: Type.Literal("workspace"), workspace: Any("{ revision, entries, editing }") },
    "The workspace changed: a tab opened, moved, closed, seen; a block made or gone; a draft written; a prompt editor opened or closed.",
  ),
  settings: Obj(
    { ev: Type.Literal("settings"), group: Str("defaults, agents or magic-context"), keys: Type.Array(Str()) },
    "Settings an agent writes itself changed (settings_changed): what shows them reads them again.",
  ),
} as const;

export const HAP_EVENT_SCHEMAS = {
  harness_hello: Obj({ type: Type.Literal("harness_hello"), protocol: Type.Integer(), harness: Str(), session: Any("SessionView") }, "The agent is ready (hub only)."),
  harness_response: Obj({ type: Type.Literal("harness_response"), id: Str(), ok: Type.Boolean(), data: Opt(Any("The result")), error: Opt(Any("{ code, message }")) }, "The answer to a harness request."),
  harness_state: Obj({ type: Type.Literal("harness_state"), state: Any("HarnessState: madness, mode, model, tasks"), rev: Int("Its revision: the greater is newer") }, "The whole HarnessState after a change (a whole value: to a slow reader, only the latest)."),
  harness_session: Obj({ type: Type.Literal("harness_session"), session: Any("SessionView: id, file, name, cwd, leaf, model, thinking, activity, queue, usage"), rev: Int("Its revision: the greater is newer") }, "pi's view of the session changed (its leaf too: a new entry, a move in its tree; a whole value: to a slow reader, only the latest)."),
  harness_interaction_request: Obj({ type: Type.Literal("harness_interaction_request"), request: Any("InteractionRequest: id, kind, payload, toolCallId?, openedAt") }, "An interaction opens for the operator."),
  harness_interaction_closed: Obj({ type: Type.Literal("harness_interaction_closed"), interactionId: Str(), reason: Str("answered, cancelled, expired or ended") }, "An interaction closed."),
  harness_ui: Obj({ type: Type.Literal("harness_ui"), method: Str("notify, status, widget, editor_text, title, open_url") }, "An extension's UI call that every client can show (the method's fields follow)."),
  harness_component_open: Obj({ type: Type.Literal("harness_component_open"), componentId: Str(), overlay: Type.Boolean() }, "A bridged component opens (terminal clients)."),
  harness_component_render: Obj({ type: Type.Literal("harness_component_render"), componentId: Str(), lines: Type.Array(Str(), { description: "ANSI lines" }) }, "A bridged component's new lines."),
  harness_component_close: Obj({ type: Type.Literal("harness_component_close"), componentId: Str() }, "A bridged component closed."),
  harness_unwritten: Obj(
    { type: Type.Literal("harness_unwritten"), entries: Type.Array(Any("A session entry")), rev: Int("Its revision: the greater is newer") },
    "The entries the session holds while it has written no file (before its conversation: what it loaded), whole at each change (a whole value: to a slow reader, only the latest); empty once its file is written (the journal has them).",
  ),
  harness_taken: Obj(
    { type: Type.Literal("harness_taken"), request: Str("The id the prompt's client gave its harness_prompt") },
    "An operator's harness_prompt is taken: its message entered the session's context (after its user message_end), or it was handled without one (a command); how the agent that gave a subagent its work knows the work reached it.",
  ),
  harness_lane: Obj(
    {
      type: Type.Literal("harness_lane"),
      lane: Any("Lane { session, name }: the foreground subagent's"),
      record: Any("Its child's record: message_start, message_update, message_end, tool_execution_*"),
      key: Opt(Str("An ended message's item in this session's transcript (lane:<session>:<n>)")),
    },
    "A record of the foreground subagent's run: its transcript drawn in this session's.",
  ),
} as const;

export type Checked = { ok: true } | { ok: false; error: string };

function check(schema: TSchema, value: unknown, what: string): Checked {
  if (Value.Check(schema, value)) {
    return { ok: true };
  } else {
    const first = [...Value.Errors(schema, value)][0];
    const where = first?.instancePath !== undefined && first.instancePath !== "" ? ` at ${first.instancePath}` : "";
    return { ok: false, error: `${what}: ${first?.message ?? "invalid"}${where}` };
  }
}

/** A client frame, and for a request also its operation's arguments. */
export function checkClientFrame(frame: unknown): Checked {
  const k = (frame as { k?: unknown } | null)?.k;
  if (k !== "hello" && k !== "req" && k !== "hap" && k !== "chan" && k !== "chan_end" && k !== "answer") {
    return { ok: false, error: `unknown frame ${JSON.stringify(k)}` };
  } else {
    const shape = check(FRAME_SCHEMAS[k], frame, `${k} frame`);
    if (!shape.ok || k !== "req") {
      return shape;
    } else {
      const { op, args } = frame as { op: string; args: unknown };
      const schema = (OP_SCHEMAS as Record<string, TSchema>)[op];
      return schema === undefined ? { ok: false, error: `unknown operation ${op}` } : check(schema, args ?? {}, op);
    }
  }
}

/** A harness HAP request (other records are pi's and pi checks them). */
export function checkHapRequest(record: { type: string }): Checked {
  const schema = (HAP_REQUEST_SCHEMAS as Record<string, TSchema>)[record.type];
  return schema === undefined ? { ok: false, error: `unknown request ${record.type}` } : check(schema, record, record.type);
}
