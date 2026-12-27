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

A request that does not match its schema is answered with `invalid_record` and does nothing.

## Snapshot and stream

Every record of the agent's stream carries its number, `seq`: 1, 2, 3… within the agent's process
(a new process is a new agent id and starts again). Answers (`harness_response`, pi's `response`),
the agent's log and its hub frames carry none.

A client that attaches in full gets a snapshot (`harness_snapshot`): the newest entries of the
current branch, the index of the first of them (`from`) and the branch's length (`count`) — the
older ones it reads from the session's file through the hub (`session_read`, [hub.md](hub.md)) —,
the message and tool calls in flight, the session view, HarnessState, open interactions, statuses and bridged components;
`seq`, the last record it includes, and `messages`, the messages of its branch. The hub sends the
records from the attach on, before and after the snapshot's answer alike; the client keeps its
copy through a replica (`packages/protocol/src/replica.ts`): records wait while the snapshot is
awaited, those it includes are dropped (what they tell besides state — a notice, a link to open —
is still taken), the records after it are applied once, in order. A missing number is a gap: the
client takes a new snapshot. So nothing is lost or repeated, whatever turn the answer and the
records are handled in. After a compaction or a reload the client takes a new snapshot the same way.

The agent's channel is closed by a request: the hub ends its side, the agent stops its tasks,
writes its last records, ends its side and exits; the hub tells the agent's exit after its stream
ended ([hub.md](hub.md)).

The entries of a foreground subagent's lane ([subagents.md](../extending/subagents.md)) are the
session's transcript too: the snapshot and the hub's `session_read` put each after
the session's entry it came after, with an id of its own (`lane:<session>:<id>`) and its `lane`
(`{ session, name }`); live, `harness_lane` carries them and the
message the subagent writes, which the snapshot gives as `lane`. A client appends them as they come:
the same order.

What the session loaded is an entry of its own (`harness-inventory`, a custom entry the model never
gets; `packages/protocol/src/inventory.ts`): the agent appends it when it starts and after a reload,
when the set (extensions, packages, skills, prompts, themes, MCP servers, context files, settings,
commands, problems) differs from the last one recorded. Each holds the whole set; `shown` says what
a client draws of it: `full` (the first one of a session without messages), `baseline` (the first
one of a session that talked before: nothing), `changes` (`added`, `removed`). It comes to clients
as any entry (`entry_appended`, the snapshot).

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

## A session kept

`harness_keep` tells an agent that its session joined its hub's workspace: the agent writes the
session's file now, conversation or not, with pi's own header and entries, and pi appends to it from
then on; a file written already stays as it is (`packages/agent/src/keep-session.ts`; a deviation from
pi's rule, [architecture](../architecture.md)). The hub sends it when a session joins, or, for a new
session that joined while its agent started, when the agent registers.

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
