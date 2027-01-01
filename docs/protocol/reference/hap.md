# HAP reference

<!-- Generated from packages/protocol/src/schemas.ts by packages/testkit/src/docs/write-reference.ts; do not edit. -->

The records harness adds to pi's RPC between a client and an agent ([behavior](../hap.md)).

Protocol version: 20.

## Requests

### `harness_snapshot`

The agent's state for a client that attaches: its journal (file, generation, count of entries written; the entries are read through the hub: journal_read, journal_appended), the run in flight (a foreground subagent's: lane), the session view, HarnessState, open interactions and components; seq, the last record of the agent's stream it includes (every record of the stream carries its seq: 1, 2, 3… within the agent's process; answers, the log and hub frames do not), rev, the last revision of its whole values it includes (harness_state, harness_session and harness_unwritten carry their rev instead of a seq: the greater is newer), and messages, the messages of its branch.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_snapshot"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |

### `harness_prompt`

A message in an explicit mode; steers when a run is on. Answered after pi's preflight with { disposition }.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_prompt"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `text` | string | yes | The message |
| `mode` | `"plan"` \| `"build"` |  | The run's mode |
| `images` | { type, data, mimeType }[] |  | Attached images |
| `machine` | string |  | Set by the hub as it passes the request on: the machine of the operator's connection it came from; from an agent (its subagent's work), that agent's own operator's machine |
| `from` | { session, name } |  | Another session's message (task_send, task_start): dropped by the hub from a client's connection; the agent records it as a harness-message marked with its sender |

### `harness_set`

Changes the session's harness state; answered with the new HarnessState.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_set"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `madness` | boolean |  | Changes without gates |
| `model` | string |  | A model reference (provider/family[:thinking]) to select and follow |

### `harness_interrupt`

"/-": stops the long calls in flight and steers the reason.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_interrupt"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `reason` | string | yes | Steered to the model |

### `harness_interaction_response`

Answers an open interaction; the first answer wins, others get closed: answered.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_interaction_response"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `interactionId` | string | yes |  |
| `answer` | any | yes | The answer of the interaction's kind |

### `harness_task_stop`

Stops a task: a command's process group (SIGTERM, SIGKILL after a grace), a subagent's run and its tasks.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_task_stop"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `taskId` | string | yes |  |
| `force` | boolean |  | A command stopped already and still running: killed (SIGKILL) |

### `harness_work_stop`

A subagent's work stopped by its agent: its run and every task of it, their ends told to nobody.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_work_stop"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |

### `harness_task_send`

The operator's text for a running task.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_task_send"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `taskId` | string | yes |  |
| `text` | string | yes | A command's stdin as given; a subagent's steering |

### `harness_task_output`

A command's output as the session's store keeps it (stamped lines, the client draws them), after a position: { text, offset, next }.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_task_output"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `taskId` | string | yes |  |
| `offset` | integer | yes | A position in the command's output: 0 from its start; its `next` continues |
| `limit` | integer | yes | Bytes at most: whole lines, a longer line cut |

### `harness_complete`

Completions of paths on the agent's machine.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_complete"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `kind` | `"path"` \| `"file"` | yes |  |
| `prefix` | string | yes |  |

### `harness_component_input`

Keys for a bridged component.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_input"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `componentId` | string | yes |  |
| `data` | string | yes | Keys as the terminal sends them |

### `harness_component_resize`

The size a bridged component is drawn at.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_resize"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `componentId` | string | yes |  |
| `width` | integer | yes |  |
| `rows` | integer |  | The client's height for it (the component's terminal.rows) |

### `harness_component_mouse`

The pointer over a bridged component: a click, a move, the wheel at a cell.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_mouse"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `componentId` | string | yes |  |
| `event` | { type, button, x, y, wheelDelta } | yes |  |

### `harness_report`

The agent's dependencies report: the bundle, Claude Code, bundled versions. → { text }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_report"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |

### `harness_login_providers`

Providers one can log in to on the agent's machine. → { providers }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_login_providers"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |

### `harness_login`

Logs in to a provider on the agent's machine; each step is a `login` interaction; answers when the login is done, or { back: true } when the operator went back from its first step. → { back? }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_login"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `provider` | string | yes |  |
| `authType` | `"oauth"` \| `"api_key"` | yes |  |

### `harness_tree`

The session's tree as the list one moves through (pi's /tree): a row for each user message, answer and summary, depth first, indented where the tree branches. Built by the agent, flat: a long session's tree is as deep as it is long. → { rows: [{ id, depth, line, label?, current }] }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_tree"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |

### `harness_navigate`

Moves the session to another point of its tree (pi's /tree; no summary of the branch left behind: context is magic-context's); the session's leaf is another (harness_session): clients draw its branch. → { editorText?, cancelled }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_navigate"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `entryId` | string | yes |  |

### `harness_logout`

Removes a provider's stored login on the agent's machine. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_logout"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `provider` | string | yes |  |

### `harness_secret_give`

A secret the operator gives the session from a window (the browser's Send as a secret): kept as an ask_secret answer is, under the name or the next free one (_2, _3…). → { name }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_secret_give"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `name` | string | yes | The variable it is kept under (A-Z, 0-9, _) |
| `value` | string | yes | The secret (masked in every log) |

### `harness_mc_get`

magic-context's setting of the panel: the historian's model, with whose it is (user, project, default). → { historian }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_mc_get"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |

### `harness_mc_set`

The historian's model into harness's magic-context.jsonc, its comments kept. A model the project's file has is refused. → { historian }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_mc_set"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `setting` | any | yes | { key: historian, choice: ModelChoice } |

### `harness_model_select`

Selects the session's model with its thinking level: a reference the session follows (resolved again when it opens), or an exact model (the session follows no reference). → { resolved }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_model_select"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `choice` | any | yes | ModelChoice: { ref, thinking? } (followed) \| { provider, id, thinking? } (exact) |

### `harness_favorite`

Adds a model to the user's favorites (pi's enabledModels, as `provider/family[:thinking]` or `provider/id[:thinking]`) or removes it; refused when the project's settings set them. → ModelListing

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_favorite"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `choice` | any | yes | ModelChoice: the reference or exact model, with the thinking level pinned with it |
| `on` | boolean | yes |  |

### `harness_model_level`

Keeps the level a model is chosen at in the model lists (the hub's defaults.json, modelLevels), and a favorite's pinned level with it (unless the project's settings set the favorites); the session's own level stays. → ModelListing

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_model_level"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `choice` | any | yes | ModelChoice: the reference or exact model, with the thinking level a list sets it to |

### `harness_model_default`

Makes a model the one new sessions start with (the hub's defaults.json, model: `provider/family[:thinking]` or `provider/id[:thinking]`) and adds it to the favorites (unless the project's settings set them); only this request changes it, but for a home's first choice of a model. → ModelListing

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_model_default"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `choice` | any | yes | ModelChoice: the reference or exact model, with the thinking level new sessions start at |

### `harness_instructions_set`

Chooses the session's instruction set: recorded in it, the session reloads after the run if one goes on; remembered for new sessions (the hub's defaults.json) as madness is, but by a subagent. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_instructions_set"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `client` | string |  | Set by the hub as it passes the request on: the client's connection it came from |
| `name` | string | yes | one of the current instruction sets |

## Events

### `harness_hello`

The agent is ready (hub only).

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_hello"` | yes |  |
| `protocol` | integer | yes |  |
| `harness` | string | yes |  |
| `session` | any | yes | SessionView |

### `harness_response`

The answer to a harness request.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_response"` | yes |  |
| `id` | string | yes |  |
| `ok` | boolean | yes |  |
| `data` | any |  | The result |
| `error` | any |  | { code, message } |

### `harness_state`

The whole HarnessState after a change (a whole value: to a slow reader, only the latest).

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_state"` | yes |  |
| `state` | any | yes | HarnessState: madness, mode, model, tasks |
| `rev` | integer | yes | Its revision: the greater is newer |

### `harness_session`

pi's view of the session changed (its leaf too: a new entry, a move in its tree; a whole value: to a slow reader, only the latest).

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_session"` | yes |  |
| `session` | any | yes | SessionView: id, file, name, cwd, leaf, model, thinking, activity, queue, usage |
| `rev` | integer | yes | Its revision: the greater is newer |

### `harness_interaction_request`

An interaction opens for the operator.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_interaction_request"` | yes |  |
| `request` | any | yes | InteractionRequest: id, kind, payload, toolCallId?, openedAt |

### `harness_interaction_closed`

An interaction closed.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_interaction_closed"` | yes |  |
| `interactionId` | string | yes |  |
| `reason` | string | yes | answered, cancelled, expired or ended |

### `harness_ui`

An extension's UI call that every client can show (the method's fields follow).

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_ui"` | yes |  |
| `method` | string | yes | notify, status, widget, editor_text, title, open_url |

### `harness_component_open`

A bridged component opens (terminal clients).

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_open"` | yes |  |
| `componentId` | string | yes |  |
| `overlay` | boolean | yes |  |

### `harness_component_render`

A bridged component's new lines.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_render"` | yes |  |
| `componentId` | string | yes |  |
| `lines` | string[] | yes | ANSI lines |

### `harness_component_close`

A bridged component closed.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_close"` | yes |  |
| `componentId` | string | yes |  |

### `harness_unwritten`

The entries the session holds while it has written no file (before its conversation: what it loaded), whole at each change (a whole value: to a slow reader, only the latest); empty once its file is written (the journal has them).

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_unwritten"` | yes |  |
| `entries` | any[] | yes |  |
| `rev` | integer | yes | Its revision: the greater is newer |

### `harness_taken`

An operator's harness_prompt is taken: its message entered the session's context (after its user message_end), or it was handled without one (a command); how the agent that gave a subagent its work knows the work reached it.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_taken"` | yes |  |
| `request` | string | yes | The id the prompt's client gave its harness_prompt |

### `harness_lane`

A record of the foreground subagent's run: its transcript drawn in this session's.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_lane"` | yes |  |
| `lane` | any | yes | Lane { session, name }: the foreground subagent's |
| `record` | any | yes | Its child's record: message_start, message_update, message_end, tool_execution_* |
| `key` | string |  | An ended message's item in this session's transcript (lane:<session>:<n>) |
