# Data: adding a document or changing a format

What harness keeps is declared in one place and written through one package. The operator's view of
it is [operations/data.md](../operations/data.md).

## The pieces

- `packages/protocol/src/documents/document.ts`: a document's declaration (`defineDocument`: kind,
  version, the current format's TypeBox schema, the migrations, the initial state), `decode` and
  `encode`. No I/O: hubs, agents and every client (the web app and the phone app too) use it.
- `packages/protocol/src/documents/kinds.ts`: every document harness keeps; `DOCUMENTS` lists them.
- `packages/protocol/src/documents/entries.ts`: harness's session entries and the tool details
  clients draw from (`ENTRY_TYPES`, `DETAIL_TYPES`), with `writeEntry` (adds the version `v`) and
  `customData`/`entryValue` (reads through the declaration).
- `packages/store/`: the files. `DocumentFile` (a document in its file: atomic writes, its last good
  copy, migration on read, a broken file set aside and reported, a newer one read-only), `JsonFile`
  (JSON whose format is another's), `writeAtomic`, a file made in pieces (`writePiece`, `sealPieces`:
  each piece synced into its part, the part renamed into place whole), `withFileLock`, pi's files
  (`AtomicSettingsStorage`, `piSettings`, `PiFilesGuard`), session files (`guardSessionFile`), the
  home's layout (`migrateHome`, `LAYOUT_STEPS`) and its parts made at every opening (`prepareHome`).

Nothing outside `packages/store` writes a file harness keeps (`tests/store-only.test.ts` checks it).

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
(`client/cache/`, a browser's IndexedDB `harness-transcripts`, the app's `transcripts` cache) are
removed when found (`client_cache_removed`).

The TUI keeps copies of the files shown in the sessions of other machines' hubs (`display_file`'s
cards, texts and pictures) in `~/.harness/client/files/<hub>/<session>/<name>` (`client/files/`):
read in pieces (`files_get`) in the background when nothing else is read (the read planner's P4), or at once when an action
takes one. They are no documents: a copy is ready when its size and modification time are those
the card names (it is given the card's time when whole; a part, `<name>.part`, is resumed from its
size), and the copies of a session go when its hub's list drops it. A file of this machine's hub is
taken where it is.

## magic-context's own directory

`~/.harness/magic-context/` is harness's own magic-context's, apart from any other on the machine:
its data (its own format: `context.db`, …) and its configuration, `magic-context.jsonc`. The agent
names it to magic-context by its variables (`MAGIC_CONTEXT_STORAGE_DIR`, and
`MAGIC_CONTEXT_CONFIG_DIR` of `nix/npm/patches/pi-magic-context-config-dir.patch`) and writes the
settings of live compaction into the file at every start (`packages/extension/src/magic-context/config.ts`).
What magic-context kept before harness had its own is copied in once, with no layout step: the hub,
at its start, when the directory is missing, copies `~/.local/share/cortexkit/magic-context/` and
`~/.config/cortexkit/magic-context.jsonc` (by their XDG variables, as magic-context finds them) into
it, cloned where the filesystem can, made beside it and renamed whole, the originals untouched
(`packages/hub/src/magic-context.ts`, logged `magic_context_copied`); nothing there makes it
empty. An older harness beside a newer one goes on with the shared places, the newer one with its own.

## The store of secrets

The user's secrets are not harness's documents: they are a cage at the root the hub's configuration
names (`secrets.root`, else the home: `~/.harness/.cage/`), shared through the user's own git
(`packages/hub/src/secrets.ts`; [operations/install.md](../operations/install.md#secrets)). harness
keeps its `cage.yaml` — the sections' `dirs`, the recipients' group `owner`, an env per section with
its files — through `writeAtomic` under the store's lock (`.cage/local/harness.lock`), and writes
values only through cage. It is no layout step either: its root may be outside the home, and it needs
cage and the user's key. The hub makes it ready at its start, `harness __apps` as its last step,
`harness doctor --fix` and `secrets_check` when asked. Its sections and harness's own references are
declared in `packages/protocol/src/secrets.ts`: a new secret of harness's is one entry of
`HARNESS_SECRETS`.

## Moving files

A change of where files live is a layout step: `LAYOUT_STEPS[N]` in `packages/store/src/home.ts`
moves them (renames; a step may run again after a crash, so it is idempotent). The home records its
layout once the step is done; an older harness refuses a home in a newer layout.

What is made rather than moved — a directory, a file of a system's format, an initialization that
may find more to do the next time — is `prepareHome` in the same file: every opening of the home (a
window, a hub, `harness __apps`) runs it after the layout's steps, so it is idempotent and needs no
layout of its own (an older harness opens the home as before). A release adds its part there: macOS's
`macos/` (0700), where `packages/hub/src/macos-signing.ts` keeps harness's signing of Harness.app —
a keychain (Apple's format: no document, no format version) and its password — and `harness doctor`
checks it (`checkSigning`).
