# What harness keeps, and how it stays whole

Everything harness keeps is versioned and written so that a crash, a power loss or a newer or older
harness never leaves it half-written or misread. This page says where each thing lives, who owns its
format, what happens to a broken file, and how to check a home (`harness doctor`).

## Where things are

| What | File | Format |
|---|---|---|
| The home's layout (the hub's store) | `~/.harness/home.json` | harness (`home`) |
| A client store's layout | the TUIs' `~/.harness/client/layout.json`; the phone app's `layout.json`; a browser's localStorage `harness.layout`, per origin | harness (`store-layout`) |
| macOS: harness's signing of Harness.app (its keychain and that keychain's password; [install.md](install.md#the-harness-app)), the link to the app's kitty configuration | `~/.harness/macos/signing.keychain-db`, `signing.password` (0600, in `macos/`, 0700); `kitty-config` | Apple's (a keychain): no format version |
| The hub's settings | `~/.harness/hub/settings.json` | harness (`hub-settings`) |
| Open tabs, their order, blocks and drafts | `~/.harness/hub/workspace.json` | harness (`workspace`) |
| Paired devices, pairing codes | `~/.harness/hub/devices.json`, `pairings.json` | harness (`devices`, `pairings`) |
| The sessions' timers that have not ended: when the hub starts each one's agent | `~/.harness/hub/schedules.json` | harness (`schedules`) |
| What new sessions start with | `~/.harness/hub/defaults.json` | harness (`defaults`) |
| magic-context's model reference (its historian's) | `~/.harness/hub/model-refs.json` | harness (`model-refs`) |
| This machine's browser: its profile | `~/.harness/browser/profile/` | Chromium's |
| A service's configuration | `~/.harness/hub/config.json` or `--config` | harness (`hub-config`), written by the system |
| A router's configuration | `--config` | harness (`router-config`), written by the system |
| A web client's settings, window, hubs | `~/.harness/hub/clients/<device>/*.json` | harness (`client-settings`, `window`, `remotes`) |
| The TUI's settings, window, hubs | `~/.harness/client/*.json` | harness (`client-settings`, `window`, `remotes`) |
| The clients' copies of their hubs' sessions (a cache: built anew when it breaks, its hubs have the sessions; [data](../extending/data.md#derived-databases)) | the TUIs' `~/.harness/client/sessions.db`, shared by the machine's windows; a browser's OPFS, per origin; the phone app's `sessions.db` | SQLite, its schema in `user_version` |
| The TUIs' transcript images transcoded for kitty (a cache: removed whole, nothing lost; files unused for 30 days removed by the images' thread at its start; [data](../extending/data.md#derived-databases)) | `~/.harness/client/cache/images/<sha256>.png`, shared by the machine's windows | PNG, by the SHA-256 of the image's source |
| An update of harness in its configuration: its phases, versions, the lock it kept (`harness update`) | `~/.harness/update/state.json` (and each phase's log beside it) | harness (`update-run`) |
| Sessions | `~/.harness/hub/sessions/**/*.jsonl` | pi's (its header's `version`); harness's own entries in them versioned |
| The agents' settings, credentials, models | `~/.harness/agent/settings.json`, `auth.json`, `models*.json` | pi's |
| A project's settings | `.harness/settings.json`, `.harness/mcp.json` | pi's |
| harness's magic-context's configuration (live compaction alone: [settings.md](settings.md#magic-contexts-settings)), a project's over it | `~/.harness/magic-context/magic-context.jsonc`, `.cortexkit/magic-context.jsonc` | magic-context's |
| harness's magic-context's data: compressed history of the sessions | `~/.harness/magic-context/` (copied once by the home's layout step 3 from `~/.local/share/cortexkit/magic-context/` and `~/.config/cortexkit/magic-context.jsonc`, which stay as they are) | magic-context's, not touched by harness |
| Your store of secrets ([install.md](install.md#secrets)) | `<secrets.root>/.cage/` (`cage.yaml`, `store/`; `~/.harness/.cage/` by default) | cage's; harness keeps `cage.yaml`'s sections and adds this machine's key |

Not data: `~/.harness/run/` (the socket and locks of running processes), `~/.harness/log/` and the
other logs (each kept its period: [Logs](#logs)), `~/.harness/hub/attachments/` (files by their content's hash), `~/.harness/hub/index.db`
(the hub's index of the sessions, built again from them).

## Logs

Every log harness writes has an owner that removes it and a period it is kept; a log nobody
removes does not exist. The hub's pass runs at its start and every hour, and tells what it removed
in its own log (`logs_removed`, a record for each kind with how many files and bytes).

| Log | Where | Removed by | After |
|---|---|---|---|
| The hub's, its agents', its browser's and the clients' records it keeps (`harness logs`) | `~/.harness/log/<source>/<day>.jsonl` | the hub | `log.retentionDays` (3), by the day in its name |
| A window's own copy of its records | `~/.harness/log/tui/<day>.jsonl` | the window too, its own copy alone | the client's `log.retentionDays` |
| An agent's raw stderr (what it wrote outside its log: a crash's stack) | `~/.harness/log/agents/<agent>.stderr` | the hub, once that agent no longer runs | `log.retentionDays`, since its last write |
| The browser host's raw output | `~/.harness/log/browser-host/<day>.stderr` | the hub | `log.retentionDays`, by the day in its name |
| The macOS service's job: what launchd writes of it | `~/.harness/log/hub-service.log`, moved by the hub's pass into `~/.harness/log/hub-service/<day>.log` (the day of its last write) and emptied in place | the hub | `log.retentionDays`, by the day in its name |
| An update's phases (`harness update`) | `~/.harness/update/<phase>.log` | the hub | `log.retentionDays`, since its last write |
| The output of a session's commands (bash's calls, command tasks, a terminal's screen: one SQLite database a session, `store/command-output.ts`) | `~/.harness/log/commands/<session id>.db` (its `-wal`, `-shm` beside it) | its lines: the session's agent, at its start; the database: the hub, for a session whose agent does not run now (a background task silent for long keeps its output), and at once for a session its index no longer lists | `commands.logRetentionDays` (30): a line since its time, a database since its last write |
| The machine's browser's stderr | `~/.harness/run/browser/chrome.stderr` | its holder: written anew at each start of the browser | one browser's life |
| The phone app's and a browser's own copies of their records | the app's `log/`; a browser's IndexedDB `harness-log` | their client | the client's `log.retentionDays` |

An output no longer kept is answered as such: the task's output in a window, `output_get` and
`harness output` say `<id>: its output is not kept — older than <N> days, or from before harness
kept output in log/commands/`. A database that does not open is set aside
(`<name>.corrupt-<time>`, removed in time as the others) and made anew; one of a newer schema is
left to the harness that made it. Nothing of a session's workspace is removed: the commands' logs
that older versions kept there (`bash/<time>-<call>/`, `tasks/<time>-<call>/`, each with a
`combined.log`) were removed once by the hub's layout step `command-output-in-store`.

## Versions

Every document harness owns has its format's version in it (`"version": N`; a file without one is
of format 0, what harness wrote before formats were counted). harness reads every format it ever
wrote: an earlier one is migrated when read and written back in the current format, the earlier file
kept beside it as `<name>.v<N>.bak`. A file of a **newer** format (written by a newer harness) is
read-only to an older one: it is not written over, and you are told to update harness.

Each store's layout is counted the same way — the home's (`home.json`'s `layout`), a TUI's client
store's (`client/layout.json`), a browser's and the phone app's: when a version of harness moves or
removes files of a store, it does so by the store's numbered steps, once, when the store opens and
before anything reads it, and a store in a newer layout is not opened by an older harness ("... is
laid out by a newer harness (layout N, this one knows M): update harness"). What is made rather
than moved (macOS's `macos/`) is made at every opening, when missing, without a layout of its own:
an older harness opens the home as before. ([extending/data.md](../extending/data.md#changing-the-layout).)

Files written by a system or shared through git (a service's configuration, a project's files) are
migrated in memory only: harness never rewrites them.

harness's own entries in session files (its tasks, modes, model references, what a session loaded…)
carry their format's version too (`"v"`); session files are only appended to, so an earlier entry is
migrated when read. An entry of a newer format is not part of the session's state for an older
harness (its client shows it as an unknown entry).

## Writes

Every write is atomic and durable: a temporary file beside the target, `fsync`, rename over the
target, `fsync` of the directory. A reader never sees half a file, and after a crash the file is
either the old content or the new one. Before a document is written, the file as it was becomes its
last good copy (`<name>.bak`).

pi's settings (`settings.json` of the agents and of projects) are written through the storage harness
gives pi, with the same atomic write. Before an agent starts, each of pi's files in
`~/.harness/agent/` that parses becomes its last good copy; one that does not is set aside and its
last good copy restored. A file is checked again only when its size or modification time changed
since the hub last checked it, or its last good copy is gone. Before pi opens a session of an earlier pi format (which pi rewrites in
place to migrate it), harness keeps the file as it was (`<file>.v<N>.bak`).

## A broken file

A document that does not parse or does not match its format is:

1. set aside as `<name>.corrupt-<time>` (nothing is deleted);
2. replaced by its last good copy (`<name>.bak`) when that one is whole, else by its initial state;
3. told: the hub's problems go to every client's window (and the hub's status), a client's
   own to its window, an agent's to its session; each also in the logs (`document_problem`).

Look at the set-aside file to see what was lost; `harness doctor` lists them.

## harness doctor

```bash
harness doctor               # what is not as it should be
harness doctor --all         # everything checked
harness doctor --project .   # with this project's files
harness doctor --fix         # restore broken documents from their last good copies, remove locks of processes that are gone, set the signing's modes, make the store of secrets ready
harness doctor --json        # one finding per line
```

It checks every document of the home by its format, the files set aside, pi's files, every session
file (its header and pi's format, a line cut short, an entry whose parent is not before it,
harness's entries of a format this harness does not read), the locks, on macOS harness's signing
(`macos/` 0700, its keychain and password 0600, the keychain opening with its password), and the
store of secrets: made, this machine's key among its recipients, every file readable here and
encrypted for every key, no plaintext copy, nothing outside its sections or harness's contract
(`--fix` makes it, adds the key cage finds, and removes plaintext copies the store holds already).
It changes nothing without
`--fix`, and never changes sessions. Its exit code is 1 when an error is left.
