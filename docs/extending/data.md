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
  (JSON whose format is another's), `writeAtomic`, `withFileLock`, pi's files
  (`AtomicSettingsStorage`, `piSettings`, `guardPiFiles`), session files (`guardSessionFile`), the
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
