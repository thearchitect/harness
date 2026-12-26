# Settings and files

```
~/.harness/
  .gitignore            # "*"
  agent/                # the agent library's (HARNESS_CODING_AGENT_DIR)
    settings.json       #   the agents' settings (models, retry, packages; written by agents)
    auth.json           #   provider credentials
    models.json, mcp.json, mcp-auth.json
    themes/             #   themes (pi's format)
  hub/                  # the hub's
    settings.json       #   the hub's own settings (below)
    defaults.json       #   defaults of new sessions: madness, model, modelLevels, instructions, instructionsBase
    model-refs.json     #   the references behind magic-context's historian and dreamer (models.md)
    workspace.json      #   the open tabs of this hub's sessions and their drafts (below)
    devices.json, pairings.json  # paired devices and pairing codes (hashes)
    config.json         #   a service's configuration when --config names none
    sessions/           #   pi sessions
    attachments/<session>/  # files handed to sessions (pasted, dropped, picked), by content
    clients/<client>/   #   the store of each web client this hub serves: settings, window, remotes
  client/               # this machine's TUI's store
    settings.json       #   its interface settings (below)
    remotes.json        #   other machines' hubs and this device's tokens (0600)
    window.json         #   the TUI windows' state on this machine (below)
    cache/<hub>/<session>.json  # copies of transcripts: a window opened again shows them at once
  run/                  # while processes live (0700)
    hub.sock            #   the hub's socket
    hub.lock            #   who holds the hub (a window's or the service's pid)
    locks/              #   one agent per session
  log/<source>/<day>.jsonl  # the log: hub, agent, tui, app, browser (hub.md); log/agents/<id>.stderr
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

A client's own (its store); one set of keys for every client, each drawing those it has.

| Key | Meaning |
|---|---|
| `ui.theme` | The theme (a built-in name or a file in `~/.harness/agent/themes/`); without it `dark`. `system` follows the terminal's colors. |
| `ui.font.chat`, `ui.font.chrome` | The app's fonts of its two zones: `{ family, size }`, family `jetbrains-mono`, `iosevka-term`, `terminus` or `system`; unset, Terminus 22, 16 on a window too narrow for the strip at 22 ([app.md](app.md)). |
| `ui.panes` | The app's strip width: `{ left }` in pixels; unset, 20 columns of the interface's font (bounds 12 to 46). |
| `ui.notifications` | The app's notifications when a session waits (default off). |
| `ui.codeBlockIndent` | The indent of code blocks in the transcript (the library's default). |
| `ui.outputPad` | 0 or 1: the padding of tool output (default 1). |
| `ui.images.show`, `ui.images.widthCells` | Images in a terminal, and how wide (the library's defaults). |
| `ui.mermaid` | Mermaid blocks: `off`, `final`, `streaming` (the library's default). |
| `ui.scrollOff.vertical`, `ui.scrollOff.horizontal` | How far a field's cursor stays from its edges while the text goes on: lines in the chat's field (2), characters in single-line fields (10); at the text's ends the cursor comes to the edge. |
| `ui.prefetch` | What the client loads ahead in the background, whole, so a session opens at once: `all` (default: the window's tabs, then every stored session of its hubs' lists, newest first), `tabs` (the window's tabs only), `off`. A session shown is read nearest to where its window looks first; what was read is kept in the client's copy (`client/cache/`, a browser's IndexedDB), from which a window opened again shows it, its hub asked only for what came since. |
| `ui.transcript.cacheBlocks` | How many transcript blocks (entries) keep their drawn components in the TUI; past it the least recently drawn ones let them go and are made again when seen. Default: no limit. |
| `mcp.offerTo` | The MCP servers of this machine each other hub's sessions may use through this client (`{ "<hub>": ["browser"] }`; a hub it does not name may use `browser`, one with `[]` none): they get them as `<server>-on-<machine>`, their calls run here; the panel's switch **lend browser** switches `browser` ([browser.md](browser.md#a-session-on-another-machine)). |
| `keys./<command>` | A command's keys (`"keys./skill:web-research": ["w"]`, `"keys./panel proxy": ["y"]` for a row of the panel), each taken with ctrl and with alt: the command runs without other arguments in the active session; `/cfg:keys` sets them ([keys.md](keys.md#your-own-keys-cfgkeys)). An action's own key comes first: a command's key that an action has already is left out and the status line says why. |
| `keys.<action>` | A global action's own keys besides its default (`"keys.tabs.new": ["t", "shift+k"]`), each taken with ctrl and with alt; `/cfg:keys` sets them ([keys.md](keys.md#your-own-keys-cfgkeys)). The actions are those of [keys.md](keys.md#global) (`harness keys --list` gives their ids). An own key that is another action's default takes it (that default is struck); one the dialog would not set, one another action has already, or one naming no action, is left out and the status line says why. |
| `log.level` | What the client's log writes from: `error`, `warn`, `info` (default), `debug` (also the TUI's raw key bytes). |
| `log.retentionDays` | Days the client's own copy of its log is kept (default 3). |

## The hub's settings

The hub's own, in `hub/settings.json`: `settings_get` reads them, `settings_set` changes one (another
key is refused).

| Key | Meaning |
|---|---|
| `log.level` | What the hub's and its agents' log writes from: `error`, `warn`, `info` (default), `debug` (also streaming events' types) ([hub.md](hub.md#logs)). |
| `log.retentionDays` | Days the hub's log is kept (default 3). |
| `attachments.retentionDays` | Days after which a file handed to a session that no draft and no transcript names is removed (default 7). |
| `hub.keepAwake` | The machine kept from idle sleep while one of the hub's agents works — a run, its events waited for, a command of its own with a result (a background process does not count) (default on; the panel's `keep awake`). macOS by `caffeinate`; Linux by `systemd-inhibit` where logind allows it, else unavailable (Fly, WSL, a container). A lid closed without an external display still sleeps a Mac. |
| `agents.thinkingTitles` | Claude's thinking (the `anthropic` provider) shown as [titles](https://platform.claude.com/docs/en/build-with-claude/thinking/titles) — short lines on what it works on, sent while it thinks — in place of its summary, which Claude 5.6 sends only once the thinking is over (default on; `/settings`, `thinking titles`). It counts from each session's next request. What the model reads back of its thinking is the same either way. |
| `agents.lsp` | The agents' language servers: the `lsp_*` tools (references, definitions, diagnostics, `lsp_refactor`) and the prompt's texts on them (default off; the panel's ADVANCED, `lsp`). It counts from each session's next run; while it is off no language server starts. |
| `hub.network` | The hub's network access: `{ enabled, listen, proxy, url }` (default off, `127.0.0.1:8790`); the panel's NETWORK changes it (`hub_network_set`), a service's configuration overrides it ([hub.md](hub.md)). |

## Defaults of new sessions

`~/.harness/hub/defaults.json` keeps the last choice of madness, and the default
model with its thinking level (`model`: a family's reference or an exact model; only ctrl+space in a
model list changes it, and a home without one takes the first model chosen) (written under
`defaults.json.lock`: every agent of the user may write it); a new session starts with them and
records its own values in its entries. It also keeps the thinking level each
model was last set to in a model list (`modelLevels`, by `provider/family` or `provider/id`): ←/→
on a row keep it at once, a favorite's pinned level with it, and the lists open each model at it;
the session's own level (shift+tab) stays the session's.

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
