# HAP: the harness agent protocol

HAP is the stream between an agent and its hub, and through the hub between the agent and each
client that follows it in full. It is pi's RPC ([rpc.md](../../pi/coding-agent/docs/rpc.md)) with
records added: pi's commands, responses, session events and extension UI records pass unchanged
([rpc-commands.md](../../pi/coding-agent/docs/rpc-commands.md),
[rpc-extension-ui.md](../../pi/coding-agent/docs/rpc-extension-ui.md)); harness adds `harness_*`
records, listed with their fields in the [reference](reference/hap.md).

## Framing

JSON objects, one per line ([framing](../../pi/coding-agent/docs/rpc.md#framing)): LF separates
records, a CR before it is dropped, U+2028 and U+2029 are not separators. Between agent and hub
the stream runs on file descriptor 3, so nothing an extension prints can break it.

## Requests and answers

A client's `harness_*` request carries an `id` and gets exactly one `harness_response` with that
id (`ok` with `data`, or `error` with `code` and `message`). The hub rewrites ids on the way to
the agent and back, so clients choose ids freely and only the asking client gets the answer. pi's
commands get pi's `response` records the same way.

The answer to an operator's `harness_prompt` says how it was accepted (`disposition`: `handled`,
`started`, `queued`), not that the model has it: a message queued into a run goes into its context
at the run's next step. When it does (after its user `message_end`), or at once when it was handled
without a message (a command), the agent writes `harness_taken { request }` into its stream,
`request` being the id the prompt's client gave it (the hub forwards a request under
`<client>.<id>`). The agent that gave a subagent its work knows by it that the work reached the
subagent: a run the subagent began by itself before it ends none of that work.

A request that does not match its schema is answered with `invalid_record` and does nothing.

## Snapshot and stream

Every record of the agent's stream carries its number, `seq`: 1, 2, 3… within the agent's process
(a new process is a new agent id and starts again). Answers (`harness_response`, pi's `response`),
the agent's log and its hub frames carry none. Its whole values — `harness_state`,
`harness_session`, `harness_unwritten` — carry their revision instead, `rev` (1, 2, 3… within the
process, one count for the three): the newer replaces the older, and a reader slow to take them
gets only the latest of each (no gap: an older one is skipped,
[architecture.md](../architecture.md#consistency-between-processes)).

What is written and what is in flight take one path each. What the session wrote is its journal —
pi's session file, which the agent alone writes — and reaches a client only through the hub
([hub.md](hub.md#journals)): entries by their number, read (`journal_read`) and told as the journal
grows (`journal_appended`). The agent's stream carries what is in flight: the message being written,
the tools running, the session view, the state. A client ties the two by data, whatever comes
first: a message written stays shown until its copy of the journal holds an answer of its
`timestamp`, a tool's result until it holds the result of its call.

A client that attaches in full gets a snapshot (`harness_snapshot`): the journal written so far
(`journal`: its file, its generation, its count of entries; no entries), the entries the session
holds while pi has written no file (`unwritten`: before the conversation, what it loaded; whole again
at each change, `harness_unwritten`, and empty once the file is written, which has them), the
message and tool calls in flight, the session view (its `leaf` among it: the branch a client draws is the path from it to
the root), HarnessState, open interactions, statuses and bridged components; `seq`, the last record
it includes, `rev`, the last revision of its whole values it includes, and `messages`, the messages of its branch (a foreground lane's next place, for its
caller agent). The hub sends the
records from the attach on, before and after the snapshot's answer alike; the client keeps its
copy through a replica (`packages/protocol/src/replica.ts`): records wait while the snapshot is
awaited, those it includes are dropped (what they tell besides state — a notice, a link to open —
is still taken), the records after it are applied once, in order. A missing number is a gap: the
client takes a new snapshot. A whole value is applied when its `rev` is greater than the
snapshot's and than the last of its kind applied. So nothing is lost or repeated, whatever turn the answer and the
records are handled in. A move in the session's tree is a new leaf (`harness_session`); a
compaction is an entry of the journal: neither asks for a snapshot.

The agent tells its hub of each write of the journal, outside its stream: `harness_journal { bytes }`,
the file's size after it — after each entry pi appends and each rewrite of pi's (pi's two methods
wrapped on the instance, `packages/agent/src/journal.ts`), after the file kept before the
conversation, and after the session opened or changed. The hub indexes what the file gained and
tells its clients.

The agent's channel is closed by a request: the hub ends its side, the agent stops its tasks,
writes its last records, ends its side and exits; the hub tells the agent's exit after its stream
ended ([hub.md](hub.md)).

The entries of a foreground subagent's lane ([subagents.md](../extending/subagents.md)) are the
session's transcript too: a client composes them from its copy of the subagent's own journal, each
after the session's entry it came after (the session's `harness-lane` anchors,
`packages/protocol/src/lanes.ts`), with an id of its own (`lane:<session>:<n>`) and its `lane`
(`{ session, name }`); live, `harness_lane` carries what the subagent has in flight — the message it
writes, which the snapshot gives as `lane`, its tools — shown until the lane's journal holds it.

What the session loaded is an entry of its own (`harness-inventory`, a custom entry the model never
gets; `packages/protocol/src/inventory.ts`): the agent appends it when it starts and after a reload,
when the set (extensions, packages, skills, prompts, themes, MCP servers, context files, settings,
commands, problems, warnings — an entry written before warnings has none) differs from the last one recorded. Each holds the whole set; `shown` says what
a client draws of it: `full` (the first one of a session without messages), `baseline` (the first
one of a session that talked before: nothing), `changes` (`added`, `removed`). It comes to clients
as any entry: with the journal once written, among the `unwritten` entries before.

## Interactions

`harness_interaction_request` opens an interaction for the operator; any client may answer with
`harness_interaction_response`. The first answer wins; every client then gets
`harness_interaction_closed` with the reason (`answered`, `cancelled` when the run's signal
aborted, `ended` when the agent stops).

## Bridged components

When an extension calls `ctx.ui.custom()`, the agent looks at the clients following it in full that
declared the `component-bridge` capability (the hub keeps their connections current with
`harness_clients`). With none, the component waits for one and the status line says so. Then
`harness_component_open` announces the component, `harness_component_render` carries its ANSI lines
after every render request, a client sends keys (`harness_component_input`), clicks
(`harness_component_mouse`) and its size (`harness_component_resize`), and `harness_component_close`
ends it on every client.

A component has one terminal, whatever the clients showing it. Its size is that of the client the
operator acted in last — the one a message, keys, a click, an answer or an interrupt came from (the hub
names each request's client in `client` as it passes it on); with none yet, the first client that
tells its size. Another client's size is kept for when the operator acts there; the owner gone, the
client that told its size last takes over. The other clients show the same lines.

## Lent MCP servers

`harness_offers { machines: [{ machine, servers }] }` tells an agent the MCP servers clients lend its
hub now ([hub.md](hub.md#mcp-channels)); the agent registers each as `<server>-on-<machine>` and
removes what is no longer lent.

## Subscription limits

A login to a subscription is shared by all of a hub's agents, and so are its limits. An answer that
tells them (`packages/extension/src/core/subscription-limits.ts`) makes the agent write
`harness_limits_told { provider, limits, at }` (`at`: the time of the answer), for the hub alone; the
hub keeps the latest of each provider (`anthropic`, `openai-codex`) in memory, an older `at` not
taken, and tells every agent `harness_limits { providers }` whole at its start and at every change;
an agent takes each provider's unless it knows a later one itself. Neither is a record of the
agent's stream; limits are not shared between hubs (`packages/protocol/src/limits.ts`).

## Timers

A session's timers (tasks of kind `timer`: [subagents.md](../extending/subagents.md#timers)) are
ended by its agent. At the session's start in the agent and at each change (a timer started, ended,
stopped), the agent writes `harness_timers { session, file, timers: [{ taskId, at }] }` (`at`: epoch
ms), the timers that wait whole, for the hub alone and outside its stream; a subagent writes none.
The hub keeps them in `hub/schedules.json` (kind `schedules`) and, at a timer's time, starts the
agent of `file` when no agent serves the session (`packages/hub/src/schedules.ts`).

## A session kept

`harness_keep` tells an agent that its session joined its hub's workspace: the agent writes the
session's file now, conversation or not, with pi's own header and entries, and pi appends to it from
then on; a file written already stays as it is (`packages/agent/src/keep-session.ts`; a deviation from
pi's rule, [architecture](../architecture.md)). The hub sends it when a session joins, or, for a new
session that joined while its agent started, when the agent registers. The agent keeps the file the
same way when the operator's own command is recorded first (a session with an entry is not empty).
Either file kept is told (`harness_journal`).

## Settings

An agent writes the defaults, the library's settings and magic-context's itself (its tools, the
panel's requests, the model lists); after a write it tells its hub through its own connection
(`settings_changed { group, keys }`), and the hub tells every agent `harness_settings { group, keys }`
(each takes the library's settings again) and every client the event `settings`. The hub's own and
a client's are written by their owners: an agent asks the hub (`settings_apply`) and, for the client
its session's operator's last message came from, the hub asks that client (`ask` frames:
`client_settings_get`, `client_settings_apply`; [settings.md](../operations/settings.md#settings-from-the-agent)).

## The way out

An agent starts with the hub's gateway and what may go past it in its environment
([proxy.md](../operations/proxy.md)). A change comes as `harness_provider_gate { change, proxy, direct
}`: the agent closes what it no longer lets and answers `harness_provider_gate { change }`; the hub
answers the client that made the change once every agent has.

## Versions

`harness_hello` carries the agent's protocol version and harness version. A hub refuses agents
and clients of an incompatible protocol version (`version_mismatch`).
