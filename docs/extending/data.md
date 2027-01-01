# Data: adding a document or changing a format

What harness keeps is declared in one place and written through one package. The operator's view of
it is [operations/data.md](../operations/data.md).

## The pieces

- `packages/protocol/src/documents/document.ts`: a document's declaration (`defineDocument`: kind,
  version, the current format's TypeBox schema, the migrations, the initial state), `decode` and
  `encode`. No I/O: hubs, agents and every client (the web app and the phone app too) use it.
- `packages/protocol/src/documents/kinds.ts`: every document harness keeps; `DOCUMENTS` lists them.
- `packages/protocol/src/layouts/`: each store's layout — its numbered steps, one file per store
  (`hub.ts`, `client.ts`, `web.ts`, `app.ts`) — and the scheme they share (`sequence.ts`:
  `defineLayout`, `stepsAfter`, `runLayoutSteps`, `LayoutTooNew`).
- `packages/protocol/src/documents/entries.ts`: harness's session entries and the tool details
  clients draw from (`ENTRY_TYPES`, `DETAIL_TYPES`), with `writeEntry` (adds the version `v`) and
  `customData`/`entryValue` (reads through the declaration).
- `packages/store/`: the files. `DocumentFile` (a document in its file: atomic writes, its last good
  copy, migration on read, a broken file set aside and reported, a newer one read-only), `JsonFile`
  (JSON whose format is another's), `writeAtomic`, a file made in pieces (`writePiece`, `sealPieces`:
  each piece synced into its part, the part renamed into place whole), `withFileLock`, pi's files
  (`AtomicSettingsStorage`, `piSettings`, `PiFilesGuard`), session files (`guardSessionFile`), the
  layouts of the hub's and a TUI's client stores (`migrateStore`; `migrateHome`, `migrateClient`)
  and the home's parts made at every opening (`prepareHome`).

Nothing outside `packages/store` writes a file harness keeps (`tests/store-only.test.ts` checks it),
and nothing outside a layout's step removes, moves or copies files once at start
(`tests/layout-only.test.ts`).

## A new document

1. Declare it in `kinds.ts`: `version: 1`, its schema, `migrations: { 1: ADOPT }` (or the step from
   what was written before, if anything was), `initial`. Add it to `DOCUMENTS`.
2. Add its fixtures to `tests/fixtures/documents.json`: one per format, from 0 when files of it exist
   without a version, else from 1.
3. Read and write it through `new DocumentFile(DEF, path, { report })`; `report` tells the operator
   (the hub's `documentProblem`, a window's `reportProblem`, a session's notification). A file
   written by a system or shared through git is `shared: true`: never written, never set aside.
4. Add it to `harness doctor` (`packages/cli/src/doctor.ts`) and to the table of
   [operations/data.md](../operations/data.md).

## Changing a format

1. Raise `version` by one and change the schema to the new format.
2. Add the migration from the previous version: `migrations[N]` takes the value of format N-1 and
   returns the value of format N. It is pure, total over every valid value of N-1, and never reads
   files. Data is kept: a field that goes is carried into what replaces it, or dropped only when
   nothing reads it any more.
3. Add a fixture of the new format to `tests/fixtures/documents.json` — and keep every earlier one:
   `documents.test.ts` decodes each to the current format.

The same for an entry or a detail in `entries.ts` (`tests/fixtures/entries.json`). An entry is
migrated when read, never rewritten: session files are only appended to.

## Derived databases

`~/.harness/hub/index.db` is the hub's index of the sessions' journals: each file's summary and each
entry's place in its file (its line, id, parent, kind; no texts), kept in SQLite by
`packages/hub/src/journal-index.ts` and read on from where it stopped as pi appends. It is no
document: no format version in a declaration, no migrations, no last good copy. Its schema's version
is SQLite's `user_version`; a database of another schema, or one that does not open or breaks, is
removed and built again from the journals, and the hub's log says so (`journal_index_rebuilt`). The
hub makes it when it is missing; no layout step moves it.

The output of a session's commands, `~/.harness/log/commands/<session id>.db`
(`packages/store/src/command-output.ts`), is neither a document nor derived: it is a log. Its
schema's version is `user_version`; only the session's agent writes it (WAL, a transaction at a turn
of its loop), any other reader opens it read-only. A database that does not open is set aside
(`<name>.corrupt-<time>`, `command_output_reset` in the agent's log) and made anew, never restored:
a log has no last good copy; one of a newer schema is another version's, left as it is, nothing
written to it and its reads refused. Its lines go after `commands.logRetentionDays`, the database
with its session ([data.md](../operations/data.md#logs)).

Every client keeps whole copies of its hubs' sessions in a database of its own, the client's store
(`packages/client/src/store/`): each journal's entries by number as its hub delivers them
(`journal_read`, `journal_appended`; a hub's list reconciles it on every connection), and what is
derived from them along each branch — the rows an entry's items take, their notices, their
searchable text (an FTS5 trigram index). The TUI's is `~/.harness/client/sessions.db`
(`node:sqlite`, WAL), shared by every window of the machine, each window's on a thread of its own
(`packages/tui/src/store-worker.ts`, its one writer; the window reaches it by messages as the web
reaches its Worker); a browser's is in OPFS (sqlite-wasm's
`opfs-sahpool` in a Worker: one tab of an origin holds it, another keeps its copies in memory); the
phone app's is expo-sqlite's `sessions.db`. It is no document either: its schema's version is
`user_version`, raised with every change of what is derived; a database of an earlier schema, or
one that does not open, is built anew and filled again from the hubs (`client_store_rebuilt` in the
client's log); one of a newer schema is another version's, left as it is, and this window keeps its
copies in memory (`client_store_memory`). A store whose thread or Worker fails fails the calls
waiting for it (`client_store_failed`); a TUI window goes on with its copies in memory. Every
opening keeps the write-ahead log to 64 MiB after a checkpoint (`journal_size_limit`). The copies of transcripts of earlier versions
(`client/cache/`, a browser's IndexedDB `harness-transcripts`, the app's `transcripts` cache) were
removed by the first step of each client store's layout ([Changing the layout](#changing-the-layout)).

The TUI keeps copies of the files shown in the sessions of other machines' hubs (`display_file`'s
cards, texts and pictures) in `~/.harness/client/files/<hub>/<session>/<name>` (`client/files/`):
read in pieces (`files_get`) in the background when nothing else is read (the read planner's P4), or at once when an action
takes one. They are no documents: a copy is ready when its size and modification time are those
the card names (it is given the card's time when whole; a part, `<name>.part`, is resumed from its
size), and the copies of a session go when its hub's list drops it. A file of this machine's hub is
taken where it is.

The TUI keeps the images of the transcript it transcoded for kitty (every one not PNG) in
`~/.harness/client/cache/images/<sha256 of the source>.png` (`client/cache/images/`), shared by the
machine's windows: its images' thread reads an image there before it transcodes it, and writes what
it transcoded atomically. A cache: removed whole, nothing is lost; a file that does not read as a
whole PNG is made again (`client_image_cache_rebuilt` in the client's log). Its thread keeps it
bounded by use: a file read is marked used, and at the thread's start the files unused for 30 days
are removed (`client_images_swept`).

## magic-context's own directory

`~/.harness/magic-context/` is harness's own magic-context's, apart from any other on the machine:
its data (its own format: `context.db`, …) and its configuration, `magic-context.jsonc`. The agent
names it to magic-context by its variables (`MAGIC_CONTEXT_STORAGE_DIR`, and
`MAGIC_CONTEXT_CONFIG_DIR` of `nix/npm/patches/pi-magic-context-config-dir.patch`) and writes the
settings of live compaction into the file at every start (`packages/extension/src/magic-context/config.ts`).
What magic-context kept before harness had its own is copied in once, by the home's layout step 3
(`magic-context-copied`): when the directory is missing, `~/.local/share/cortexkit/magic-context/`
and `~/.config/cortexkit/magic-context.jsonc` (by their XDG variables, as magic-context finds them)
are copied into it, cloned where the filesystem can, made beside it and renamed whole, the
originals untouched (`packages/store/src/magic-context-copy.ts`, logged as the step); nothing there
makes it empty. A copy that fails is told as a warning and the step counts as done: the agents'
magic-context starts without what was kept before.

## The store of secrets

The user's secrets are not harness's documents: they are a cage at the root the hub's configuration
names (`secrets.root`, else the home: `~/.harness/.cage/`), shared through the user's own git
(`packages/store/src/secrets.ts`; [operations/install.md](../operations/install.md#secrets)). harness
keeps its `cage.yaml` — the sections' `dirs`, the recipients' group `owner`, an env per section with
its files — through `writeAtomic` under the store's lock (`.cage/local/harness.lock`), and writes
values only through cage. It is no layout step either: its root may be outside the home, and it needs
cage and the user's key. The hub makes it ready at its start, `harness __apps` as its last step,
`harness doctor --fix` and `secrets_check` when asked. Its sections and harness's own references are
declared in `packages/protocol/src/secrets.ts`: a new secret of harness's is one entry of
`HARNESS_SECRETS`.

## Changing the layout

Every store harness keeps has a layout: where its files lie. It changes only by the store's numbered
steps, declared in `packages/protocol/src/layouts/` — one file per store — and applied forward,
once, when the store opens:

| Store | Its steps | Applied by | Its number kept in |
|---|---|---|---|
| hub (the home, `~/.harness`) | `hub.ts` | `migrateHome` (`packages/store/src/home.ts`), at every opening of the home | `~/.harness/home.json` (`home`) |
| a TUI's client store (`~/.harness/client`) | `client.ts` | `migrateClient` (`packages/store/src/client-layout.ts`), at every opening of the home, before anything reads the client's store | `~/.harness/client/layout.json` (`store-layout`) |
| a browser's client store, per origin | `web.ts` | `packages/app/src/layout.web.ts`, when the page connects, before its store opens | localStorage `harness.layout` (`store-layout`) |
| the phone app's client store | `app.ts` | `packages/app/src/layout.ts`, when the app connects, before its store opens | `layout.json` among the app's documents (`store-layout`) |

The rules:

- A store records the number of the last step applied to it; a store without its record is at 0
  (made before its steps were counted, or new: every step runs, each finding what it finds).
- Opening applies the steps after that number, in order, writing the number after each: a step cut
  short runs again, so every step is idempotent. Each step applied is logged (`layout_step`; the
  hub's and the TUI's log sources for the home's two stores, the app's for the others).
- A store of a number this harness does not know, or whose record is of a newer format, is refused:
  `<path> is laid out by a newer harness (layout N, this one knows M): update harness`. The window,
  the hub and `harness app` print it and end; the web and the phone app show it in place of
  connecting.
- Steps are only added, never changed or removed, and there is no step back: an older harness meets
  a newer store's number and refuses it.
- A one-time removal, move or copy of a store's files outside a step does not exist
  (`tests/layout-only.test.ts` names every other call that removes, moves or copies files, and why
  it is no change of a layout).

To add a step:

1. Append it to its store's declaration in `packages/protocol/src/layouts/<store>.ts`: the next
   number, a name never used before, what it does.
2. Implement it, by its name, where its store's steps are applied (the table above); tsc wants every
   declared step implemented. It returns what it did for the log (`undefined`: nothing to do;
   `failed`: a part it may give up on, told as a warning).
3. Append it to `tests/fixtures/layouts.json`, and test it from a store of every layout before it,
   and run twice.

What is made rather than moved — a directory, a file of a system's format, an initialization that
may find more to do the next time — is no step: it is `prepareHome` (`packages/store/src/home.ts`): every opening of the home (a
window, a hub, `harness __apps`) runs it after the layout's steps, so it is idempotent and needs no
layout of its own (an older harness opens the home as before). A release adds its part there: macOS's
`macos/` (0700), where `packages/hub/src/macos-signing.ts` keeps harness's signing of Harness.app —
a keychain (Apple's format: no document, no format version) and its password — and `harness doctor`
checks it (`checkSigning`).
