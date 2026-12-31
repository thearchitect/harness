# Settings and files

```
~/.harness/
  .gitignore            # "*"
  .cage/                # your store of secrets when the hub's configuration names no secrets.root (install.md#secrets)
  agent/                # the agent library's (HARNESS_CODING_AGENT_DIR)
    settings.json       #   the agents' settings (models, retry, packages; written by agents)
    auth.json           #   provider credentials
    models.json, mcp.json, mcp-auth.json
    themes/             #   themes (pi's format)
  hub/                  # the hub's
    settings.json       #   the hub's own settings (below)
    defaults.json       #   defaults of new sessions: madness, model, modelLevels, instructions, instructionsBase
    model-refs.json     #   the reference behind magic-context's historian (models.md)
    workspace.json      #   the open tabs of this hub's sessions and their drafts (below)
    devices.json, pairings.json  # paired devices and pairing codes (hashes)
    config.json         #   a service's configuration when --config names none
    sessions/           #   pi sessions
    index.db            #   the journals' index: each entry's place (built again from them)
    attachments/<session>/  # files handed to sessions (pasted, dropped, picked), by content
    clients/<client>/   #   the store of each web client this hub serves: settings, window, remotes
  client/               # this machine's TUI's store
    settings.json       #   its interface settings (below)
    remotes.json        #   other machines' hubs and this device's tokens (0600)
    window.json         #   the TUI windows' state on this machine (below)
    sessions.db         #   copies of its hubs' sessions, shared by the machine's windows (SQLite; built again when it breaks)
  magic-context/        # harness's own magic-context: its data (context.db, …) and magic-context.jsonc (below)
  run/                  # while processes live (0700)
    hub.sock            #   the hub's socket
    hub.lock            #   who holds the hub (a window's or the service's pid)
    locks/              #   one agent per session
  log/<source>/<day>.jsonl  # the log: hub, agent, tui, app, browser (hub.md); log/agents/<id>.stderr,
                            # log/browser-host/<day>.stderr, log/hub-service/<day>.log (data.md, Logs)
```

A new version starts from what it finds in the home: it converts nothing of earlier versions.

## The workspace

Each hub keeps the user's open tabs of its sessions in `workspace.json`, in order, each with what of
it was seen (which clears its ✓/✗) and its draft — the message being written there, shared by every
device: begun on one, finished on another. A draft goes to the hub at most once a second and at once
on leaving its tab or quitting, written over the text it was made from: another device's text there
is never overwritten. A field with nothing of its own takes another device's text at once; of two
devices typing at once, the one whose write reached the hub first wins, and the other's field takes
its text with its own one `ctrl+z` away, and says so. While the prompt editor has a draft (ctrl+g)
no field takes typing; its text is the draft when it closes. Changes of the tabs carry the revision
they were read at, so clients changing them at once keep each other's.

A session belongs there once it differs from a new one: a message, a draft (text or an attached
file), a name. Until then it is its window's alone and closing it leaves nothing; wiped back to a
new one (no message, the draft empty) it is its window's alone again. A tab whose session has a
draft and no message yet comes back after a restart as a new session in its folder with the draft;
one whose session file is gone is removed, and the status line says so.

Files pasted, dropped or picked go to the hub at once (`attachments/<session>/<sha256>.<ext>`), never
to a temporary directory, so a draft naming them lasts; one that no draft and no transcript names is
removed after `attachments.retentionDays`.

## A window's state

What depends on the screen — where each tab's transcript was scrolled, expanded tool output, the
item shown, the terminal shown — the active tab and the hub chosen in the strip belong to the
client, in its store (below), as one `window` file whatever hubs it opens: written merged by tab,
so two windows keep each other's tabs; the active tab and hub are the window's that wrote last. They
are kept at most every half second and on quitting.

## A client's store

Everything of the interface is the client's, whatever hubs it opens: its settings (below), its
window's state, its other hubs with their credentials. One store per client:

- the TUI: this machine's `client/` (`settings.json`, `window.json`, `remotes.json`), shared by its
  windows under each file's lock; one window's change reaches the others at once;
- a phone app: files of its own documents (its hubs' tokens in the system's keychain);
- the web client: at the hub that served its page, `hub/clients/<device>/` (`local` for this
  machine's `harness app` window), through `client_state_get`/`client_state_set` — never the
  browser's storage. Revoking the device removes it, renaming it keeps it.

## Interface settings

A client's own (its store); one set of keys for every client, each drawing those it has. The
panel's UI tab sets them, a row each (`/panel <row>`: [app.md](app.md)), all but `ui.panes` (the
strip's edge dragged), `mcp.withheldFrom` (HUB's LENDING) and the keys (`/cfg:keys`).

| Key | Default | Meaning |
|---|---|---|
| `ui.theme` | `dark` | The theme (a built-in name or a file in `~/.harness/agent/themes/`). `system` follows the terminal's colors. |
| `ui.font.chat`, `ui.font.chrome` | — | The app's fonts of its two zones: `{ family, size }`, family `jetbrains-mono`, `iosevka-term`, `terminus` or `system`; unset, Terminus 22, 16 on a window too narrow for the strip at 22 ([app.md](app.md)). |
| `ui.panes` | — | The app's strip width: `{ left }` in pixels; unset, 20 columns of the interface's font (bounds 12 to 46). |
| `ui.notifications` | `false` | The app's notifications when a session waits. |
| `ui.codeBlockIndent` | — | The indent of code blocks in the transcript (unset: the library's default). |
| `ui.outputPad` | `1` | 0 or 1: the padding of tool output. |
| `ui.images.show`, `ui.images.widthCells` | — | Images in a terminal, and how wide (unset: the library's defaults). |
| `ui.mermaid` | `streaming` | Mermaid blocks: `off` (as code), `final` (drawn when the reply ends), `streaming` (drawn while it streams) ([diagrams.md](diagrams.md)). |
| `ui.mermaid.images` | `true` | Mermaid blocks as images in a terminal that shows them. |
| `ui.mermaid.source` | `false` | The code of a Mermaid block above its diagram. |
| `ui.scrollOff.vertical` | `2` | How far the chat field's cursor stays from its edges while the text goes on, in lines; at the text's ends the cursor comes to the edge. |
| `ui.scrollOff.horizontal` | `10` | The same for single-line fields, in characters. |
| `ui.prefetch` | `all` | What the client copies ahead in the background into its store of sessions, whole, so a session opens at once: `all` (the other tabs' ends, nearest to the one shown first, then the tabs' bodies, then every stored session of its hubs' lists, newest first, their ends before their bodies; the lists read again once a minute), `tabs` (the window's tabs only), `off` (only what the window shows). What a session shown needs is read first, whatever the setting: the page around where its window looks, and what its journal gains as it is written. Nothing is copied ahead until the window shows something, so the session it opens is read first. |
| `mcp.withheldFrom` | — | The MCP servers of this machine this client does not lend each other hub's sessions (`{ "<hub>": ["browser"] }`): every other one that can be lent is, a server new in `mcp.json` at once (a server with `lend: false`, one reached by its URL and one with `enabled: false` never are); they get them as `<server>-on-<machine>`, their calls run here; the panel's LENDING switches them, a row each ([browser.md](browser.md#a-session-on-another-machine)). An earlier `mcp.offerTo` (the servers allowed, the browser alone by default) is read as the browser withheld where it was not allowed. |
| `keys./<command>` | — | A command's keys (`"keys./skill:web-research": ["w"]`, `"keys./panel proxy": ["y"]` for a row of the panel), each taken with ctrl and with alt: the command runs without other arguments in the active session; `/cfg:keys` sets them ([keys.md](keys.md#your-own-keys-cfgkeys)). An action's own key comes first: a command's key that an action has already is left out and the status line says why. |
| `keys.<action>` | — | A global action's own keys besides its default (`"keys.tabs.new": ["t", "shift+k"]`), each taken with ctrl and with alt; `/cfg:keys` sets them ([keys.md](keys.md#your-own-keys-cfgkeys)). The actions are those of [keys.md](keys.md#global) (`harness keys --list` gives their ids). An own key that is another action's default takes it (that default is struck); one the dialog would not set, one another action has already, or one naming no action, is left out and the status line says why. |
| `log.level` | `info` | What the client's log writes from: `error`, `warn`, `info`, `debug` (also the TUI's raw key bytes). |
| `log.retentionDays` | `3` | Days the client's own copy of its log is kept. |

## The hub's settings

The hub's own, in `hub/settings.json`: `settings_get` reads them, `settings_set` changes one (another
key is refused); the hub's status (`hub_status`, the `hub` event) carries them, so every window shows
a change at once, whoever made it.

| Key | Default | Meaning |
|---|---|---|
| `log.level` | `info` | What the hub's and its agents' log writes from: `error`, `warn`, `info`, `debug` (also streaming events' types) ([hub.md](hub.md#logs)). |
| `log.retentionDays` | `3` | Days the hub's log is kept: its JSONL days, the agents' and its services' own files ([data.md](data.md#logs)). |
| `attachments.retentionDays` | `7` | Days after which a file handed to a session that no draft and no transcript names is removed. |
| `commands.logRetentionDays` | `30` | Days the logs of agents' commands and tasks are kept (the panel's `command logs days`): a command's folder in its session's workspace (`bash/`, `tasks/`) goes once its newest file is older, while no agent of that session runs; the rest of the workspace stays ([data.md](data.md#logs)). |
| `hub.keepAwake` | `true` | The machine kept from idle sleep while one of the hub's agents works — a run, its events waited for, a command of its own with a result (a background process does not count) (the panel's `keep awake`). macOS by `caffeinate`; Linux by `systemd-inhibit` where logind allows it, else unavailable (Fly, WSL, a container). A lid closed without an external display still sleeps a Mac. |
| `agents.thinkingTitles` | `true` | Claude's thinking (the `anthropic` provider) shown as [titles](https://platform.claude.com/docs/en/build-with-claude/thinking/titles) — short lines on what it works on, sent while it thinks — in place of its summary, which Claude 5.6 sends only once the thinking is over (`/settings`, `thinking titles`). It counts from each session's next request. What the model reads back of its thinking is the same either way. |
| `agents.lsp` | `false` | The agents' language servers: the `lsp_*` tools (references, definitions, diagnostics, `lsp_refactor`) and the prompt's texts on them (the panel's ADVANCED, `lsp`). It counts from each session's next run; while it is off no language server starts. |
| `hub.network` | `{"enabled":false,"listen":"127.0.0.1:8790","proxy":false}` | The hub's network access: `{ enabled, listen, proxy, url }`; the panel's NETWORK changes it (`hub_network_set`), a service's configuration overrides it ([hub.md](hub.md)). |
| `agents.proxy` | — | The proxy the agents reach their model providers through, its credentials inside ([proxy.md](proxy.md)): a secret, changed by hand only — the panel's PROXY, `harness hub proxy` (`hub_provider_proxy_set`). With `secret`, its credentials are in the store of secrets (`harness:proxy.env`) and its `url` is without them. |

The hub's configuration (`hub/config.json`, or the service's `--config`; written by you or your
system, never by harness) names where your store of secrets is:

```json
{ "version": 4, "secrets": { "root": "~/dotfiles/harness-secrets" } }
```

`secrets.root` is absolute or `~/…`, a directory of your own git; without it the store is in
`~/.harness` ([install.md](install.md#secrets)). A window that holds the hub reads it from
`hub/config.json` too. The panel's HUB → ADVANCED shows it (`secrets`: the root, or `no key` and
why), read-only.

## Defaults of new sessions

`~/.harness/hub/defaults.json` keeps the last choice of madness, and the default
model with its thinking level (`model`: a family's reference or an exact model; only ctrl+space in a
model list changes it, and a home without one takes the first model chosen) (written under
`defaults.json.lock`: every agent of the user may write it); a new session starts with them and
records its own values in its entries. It also keeps the thinking level each
model was last set to in a model list (`modelLevels`, by `provider/family` or `provider/id`): ←/→
on a row keep it at once, a favorite's pinned level with it, and the lists open each model at it;
the session's own level (shift+tab) stays the session's.

| Key | Default | Meaning |
|---|---|---|
| `madness` | `false` | Changes without gates in new sessions: the last choice of `/madness` (by hand only). |
| `model` | — | The model new sessions start with: a family's reference or an exact model, with its thinking level (`provider/family[:level]`). |
| `modelLevels` | — | The thinking level each model is chosen at in the model lists, by `provider/family` or `provider/id`. |
| `instructions` | `current-fable` | The instruction set new sessions take (below). |

## Instruction sets

Everything harness tells the model — its system prompt, its tools' descriptions, its bundled
skills — is one instruction set ([prompt-style.md](../extending/prompt-style.md)):
`current-fable`, `current-points` or `current-prose`, the same meanings, their instructions each
told in its own form, their rules, tools' texts and skills one. A session runs on one set, as on one
model: the panel's SESSION tab lists them, a radio row each (`/panel instructions`); choosing one
records it in the session, which reloads to take it (after the run, if one goes on), and new
sessions take it too, as with madness (`defaults.json`: `instructions`, `current-fable` when none).
A session opened again keeps its set, its subagents work by it, and the status line names any set
but `current-fable`. A session or a default naming a set this harness has not runs on
`current-fable`, and the session says so.

The favorites of the model list (space there) are pi's `enabledModels` in
`~/.harness/agent/settings.json`, or the project's `.harness/settings.json`, which wins and is not
changed from the list.

## The agents' settings

`~/.harness/agent/settings.json` is the agents' library's ([its reference](../../pi/coding-agent/docs/settings.md)),
written by the agents under the library's lock on the file; a project's `.harness/settings.json`
wins over it. These are the keys harness uses; the library's others are its terminal interface's
(harness has its own: a client's settings above), its compaction's (magic-context keeps the context),
or its own records. A change of one, from the model list or the agent, is taken by every agent of
the hub at once.

| Key | Default | Meaning |
|---|---|---|
| `defaultThinkingLevel` | `medium` | Startup thinking level. |
| `modelThinkingLevels` | — | Per-model startup thinking levels keyed by exact `provider/modelId`. |
| `thinkingBudgets` | — | Token budgets for the `minimal`, `low`, `medium` and `high` thinking levels. |
| `enabledModels` | — | The favorites of the model list: model patterns. |
| `notices` | — | Notices in the transcript: `{ cacheMisses, cacheWarming, compactionCosts, reasoningDrops }`. |
| `cacheWarming` | `idle` | Keep eligible provider prompt caches warm during runs (`streaming`) and up to 30 minutes between them (`idle`), or `off`. |
| `defaultTools` | — | The library's tools enabled at startup; `+name` adds one, `-name` removes one. |
| `codemode` | — | How `codemode` presents the tools: `{ mode: on \| only, inlineBudget }`. |
| `transport` | `auto` | Preferred transport for providers that support several: `auto`, `sse`, `websocket`, `websocket-cached`. |
| `httpIdleTimeoutMs` | `300000` | HTTP header and body idle timeout in milliseconds; `0` or `disabled` turns it off. |
| `websocketConnectTimeoutMs` | `15000` | WebSocket connection timeout in milliseconds; `0` or `disabled` turns it off. |
| `retry` | — | Automatic retry of transient failures: `{ enabled, maxRetries, baseDelayMs, maxAgentDelayMs, provider: { timeoutMs, maxRetries, maxRetryDelayMs } }`. |
| `images` | — | Images sent to models: `{ autoResize, blockImages }`. |
| `warnings` | — | `{ anthropicExtraUsage }`: a warning when Anthropic subscription authentication may use paid extra usage. |
| `shellPath` | — | Custom shell executable path (a leading `~` allowed). |
| `shellCommandPrefix` | — | Prefix prepended to every shell command. |
| `npmCommand` | — | Command and arguments for npm package lookup and installation. |
| `packages` | `[]` | npm, git or local packages (`/packages`). |
| `extensions` | `[]` | Extension files or directories. |
| `skills` | `[]` | Skill files or directories. |
| `prompts` | `[]` | Prompt-template files or directories. |
| `themes` | `[]` | Theme files or directories. |
| `enableSkillCommands` | `true` | Skills as `/skill:name` commands. |

## magic-context's settings

harness runs its own magic-context, apart from any other on the machine (pi's, OpenCode's): its data
and its configuration are in `~/.harness/magic-context/`. Its first hub copied there, once, what
magic-context kept before (`~/.local/share/cortexkit/magic-context/`,
`~/.config/cortexkit/magic-context.jsonc`), leaving those as they are. It keeps the context alone —
live compaction: every agent's start writes into its file `memory.enabled`,
`memory.auto_search.enabled` and `memory.git_commit_indexing.enabled` `false`, `dreamer.disable`
`true`, `smart_notes.enabled` `false`, `embedding.provider` `"off"`.

The panel's MAGIC CONTEXT, in `~/.harness/magic-context/magic-context.jsonc` (its comments kept); a
key a project's `.cortexkit/magic-context.jsonc` sets is the project's and is not changed here. A
change is taken by every window's panel at once.

| Key | Default | Meaning |
|---|---|---|
| `historian` | — | The model that compresses old history: a reference or an exact model (`provider/model[:level]`). |

## The session

The agent's own session, named by its agent in its journal: the same name the panel's SESSION
changes. Another session's name is that session's to change.

| Key | Default | Meaning |
|---|---|---|
| `session.name` | — | The name of this session, as the lane and the panel show it. |

## Settings from the agent

The operator may ask the agent to change a setting in the chat. Every setting of the tables above
is listed by one catalog (`packages/protocol/src/settings-catalog.ts`); the agent reads its skill
`harness-settings` first, which opens its `harness_settings` tools for that run: it reads the
settings, shows the change as `key: before → after`, and makes it only after the operator agreed in
the chat — in PLAN it only agrees, the change waits for BUILD. Each change is made by the setting's
owner over the value the agent read: one changed meanwhile is a conflict and nothing is written. The
interface's settings are changed by the client the operator's last message came from; with that
client gone, they are not changed at all. A change shows at once in every window and every session.

By hand only, never from the agent: `madness` (`/madness`, the panel) and every secret (the
providers' proxy, `agents.proxy`: the panel's PROXY or `harness hub proxy on --stdin`; a secret a
session needs comes through `ask_secret`). Subagents never change settings.
