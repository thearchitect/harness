# HAP reference

<!-- Generated from packages/protocol/src/schemas.ts by packages/testkit/src/docs/write-reference.ts; do not edit. -->

The records harness adds to pi's RPC between a client and an agent ([behavior](../hap.md)).

Protocol version: 1.

## Requests

### `harness_snapshot`

The agent's state for a client that attaches: entries (with the entries of its foreground subagents' lanes after the entries they came after), the run in flight (a foreground subagent's: lane), the session view, HarnessState, open interactions and components.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_snapshot"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `limit` | integer | yes | The newest entries to include |

### `harness_entries_before`

Older entries of the current branch, for scrolling up.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_entries_before"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `cursor` | string | yes | From a snapshot or an earlier answer |
| `limit` | integer | yes |  |

### `harness_prompt`

A message in an explicit mode; steers when a run is on. Answered after pi's preflight with { disposition }.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_prompt"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `text` | string | yes | The message |
| `mode` | `"plan"` \| `"build"` \| `"simple"` |  | The run's mode |
| `images` | { type, data, mimeType }[] |  | Attached images |

### `harness_set`

Changes the session's harness state; answered with the new HarnessState.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_set"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `variant` | string |  | advanced (PLAN/BUILD) or simple |
| `madness` | boolean |  | Changes without gates |
| `implementer` | string |  | self or a subagent profile |
| `foreground` | boolean |  | The implementer's runs in the foreground draw their transcript in the session's own |
| `model` | string |  | A model reference (provider/family[:thinking]) to select and follow |
| `implementerModel` | string \| null |  | The implementer's model reference (provider/family[:thinking]); null: its profile's |

### `harness_interrupt`

"/-": stops the long calls in flight and steers the reason.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_interrupt"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `reason` | string | yes | Steered to the model |

### `harness_interaction_response`

Answers an open interaction; the first answer wins, others get closed: answered.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_interaction_response"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `interactionId` | string | yes |  |
| `answer` | any | yes | The answer of the interaction's kind |

### `harness_task_stop`

Stops a background task (its process group).

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_task_stop"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `taskId` | string | yes |  |

### `harness_task_input`

Input for a background task.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_task_input"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `taskId` | string | yes |  |
| `data` | string | yes | Written to the task's stdin |

### `harness_task_output`

A background task's output.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_task_output"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `taskId` | string | yes |  |
| `offset` | integer | yes | Byte offset in the task's output |
| `limit` | integer | yes | Bytes at most |

### `harness_subagent_send`

Operator steering of a live subagent.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_subagent_send"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `session` | string | yes | A live subagent session |
| `text` | string | yes |  |

### `harness_complete`

Completions of paths on the agent's machine.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_complete"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `kind` | `"path"` \| `"file"` | yes |  |
| `prefix` | string | yes |  |

### `harness_component_input`

Keys for a bridged component.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_input"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `componentId` | string | yes |  |
| `data` | string | yes | Keys as the terminal sends them |

### `harness_component_resize`

The size a bridged component is drawn at.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_resize"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `componentId` | string | yes |  |
| `width` | integer | yes |  |
| `rows` | integer |  | The client's height for it (the component's terminal.rows) |

### `harness_component_mouse`

The pointer over a bridged component: a click, a move, the wheel at a cell.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_component_mouse"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `componentId` | string | yes |  |
| `event` | { type, button, x, y, wheelDelta } | yes |  |

### `harness_report`

The agent's dependencies report: the bundle, Claude Code, subagent profiles, bundled versions. → { text }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_report"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |

### `harness_login_providers`

Providers one can log in to on the agent's machine. → { providers }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_login_providers"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |

### `harness_login`

Logs in to a provider on the agent's machine; each step is a `login` interaction; answers when the login is done, or { back: true } when the operator went back from its first step. → { back? }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_login"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `provider` | string | yes |  |
| `authType` | `"oauth"` \| `"api_key"` | yes |  |

### `harness_navigate`

Moves the session to another point of its tree (pi's /tree; no summary of the branch left behind: context is magic-context's); clients reload the transcript. → { editorText?, cancelled }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_navigate"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `entryId` | string | yes |  |

### `harness_logout`

Removes a provider's stored login on the agent's machine. → {}

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_logout"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `provider` | string | yes |  |

### `harness_mc_get`

magic-context's settings of the panel: the historian's model, memory (with its dreamer), the dreamer's model, each with whose it is (user, project, default). → { historian, memory, dreamer }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_mc_get"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |

### `harness_mc_set`

One of them into the user's magic-context.jsonc, its comments kept; memory turns its dreamer and its search with it. A setting the project's file has, or the dreamer's with memory off, is refused. → { historian, memory, dreamer }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_mc_set"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `setting` | any | yes | { key: historian \| dreamer, choice: ModelChoice } \| { key: memory, on } |

### `harness_model_select`

Selects the session's model with its thinking level: a reference the session follows (resolved again when it opens), or an exact model (the session follows no reference). → { resolved }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_model_select"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `choice` | any | yes | ModelChoice: { ref, thinking? } (followed) \| { provider, id, thinking? } (exact) |

### `harness_favorite`

Adds a model to the user's favorites (pi's enabledModels, as `provider/family[:thinking]` or `provider/id[:thinking]`) or removes it; refused when the project's settings set them. → ModelListing

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_favorite"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `choice` | any | yes | ModelChoice: the reference or exact model, with the thinking level pinned with it |
| `on` | boolean | yes |  |

### `harness_model_level`

Keeps the level a model is chosen at in the model lists (the hub's defaults.json, modelLevels), and a favorite's pinned level with it (unless the project's settings set the favorites); the session's own level stays. → ModelListing

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_model_level"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |
| `choice` | any | yes | ModelChoice: the reference or exact model, with the thinking level a list sets it to |

### `harness_inventory`

What this session loaded (extensions, packages, skills, prompts, themes, MCP servers, subagent profiles, context files, the project's SYSTEM.md and settings), each with where it comes from (harness, user, project, a package), its commands, and what failed to load. → { resources, commands, problems }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_inventory"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |

### `harness_subagents`

The subagent profiles this session may call, with their resolved models, and the profiles left out. → { profiles, problems }

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_subagents"` | yes |  |
| `id` | string | yes | Chosen by the client; harness_response carries it back |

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

The whole HarnessState after a change.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_state"` | yes |  |
| `state` | any | yes | HarnessState: variant, madness, implementer, foreground, mode, model, tasks, subagents |

### `harness_session`

pi's view of the session changed.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_session"` | yes |  |
| `session` | any | yes | SessionView: id, file, name, cwd, model, thinking, activity, queue, usage |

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

### `harness_task_output`

Output of a background task.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_task_output"` | yes |  |
| `taskId` | string | yes |  |
| `offset` | integer | yes |  |
| `chunk` | string | yes |  |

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

### `harness_lane`

A record of the foreground subagent's run: its transcript drawn in this session's.

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `"harness_lane"` | yes |  |
| `lane` | any | yes | Lane { session, profile, color }: the foreground subagent's |
| `record` | any | yes | Its child's record: message_start, message_update, message_end, tool_execution_* |
| `key` | string |  | An ended message's item in this session's transcript (lane:<session>:<n>) |
