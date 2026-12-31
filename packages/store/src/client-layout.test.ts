// A TUI's client store's layout (protocol/layouts/client.ts): one of every layout harness released —
// none recorded, 1 — brought to this one, step 1 removing the transcripts' copies of earlier
// versions once, recorded and harmless run again; a record that does not decode set aside, told, the
// steps run again; one of a newer layout refused.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { layoutOf } from "#protocol/layout.ts";
import { LayoutTooNew, type LayoutNote } from "#protocol/layouts/sequence.ts";
import { migrateClient } from "./client-layout.ts";

const untold = (): never => assert.fail("no document problem expected");

function home(): { home: string; cache: string; record: string } {
  const made = mkdtempSync(join(tmpdir(), "client-"));
  const layout = layoutOf(made);
  return { home: made, cache: join(layout.client, "cache"), record: layout.clientLayout };
}

test("a client store of layout 0: the transcripts' copies of earlier versions removed once, told, recorded; again, nothing", () => {
  const { home: at, cache, record } = home();
  mkdirSync(join(cache, "local"), { recursive: true });
  writeFileSync(join(cache, "local", "s.json"), "{}");
  const notes: LayoutNote[] = [];
  migrateClient(at, { report: untold, note: (note) => notes.push(note) });
  assert.equal(existsSync(cache), false);
  assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), { version: 1, layout: 1 });
  assert.deepEqual(notes, [{ level: "info", event: "layout_step", fields: { store: "client", step: 1, name: "transcripts-cache-removed", removed: cache } }]);

  // what later lies in client/cache/ is this layout's own: kept
  mkdirSync(cache);
  migrateClient(at, { report: untold, note: (note) => notes.push(note) });
  assert.ok(existsSync(cache));
  assert.equal(notes.length, 1);
});

test("a client store of layout 1 is in this layout; step 1 run again (cut short before its record) finds nothing", () => {
  const recordedOne = home();
  mkdirSync(join(recordedOne.cache), { recursive: true });
  writeFileSync(recordedOne.record, JSON.stringify({ version: 1, layout: 1 }));
  migrateClient(recordedOne.home, { report: untold, note: () => assert.fail("no step") });
  assert.ok(existsSync(recordedOne.cache));

  const cutShort = home();
  const notes: LayoutNote[] = [];
  migrateClient(cutShort.home, { report: untold, note: (note) => notes.push(note) });
  assert.deepEqual(notes.map((note) => note.fields), [{ store: "client", step: 1, name: "transcripts-cache-removed" }]);
});

test("a record that does not decode: set aside and told, the steps run again", () => {
  const { home: at, cache, record } = home();
  mkdirSync(cache, { recursive: true });
  writeFileSync(record, "not JSON at all");
  const problems: DocumentProblem[] = [];
  const notes: LayoutNote[] = [];
  migrateClient(at, { report: (problem) => problems.push(problem), note: (note) => notes.push(note) });
  assert.equal(problems.length, 1);
  assert.equal(notes.length, 1);
  assert.equal(existsSync(cache), false);
  assert.ok(readdirSync(layoutOf(at).client).some((name) => name.startsWith("layout.json.corrupt-")));
  assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), { version: 1, layout: 1 });
});

test("a client store of a newer layout is refused, nothing of it changed", () => {
  const { home: at, cache, record } = home();
  mkdirSync(cache, { recursive: true });
  writeFileSync(record, JSON.stringify({ version: 1, layout: 2 }));
  assert.throws(
    () => migrateClient(at, { report: untold, note: () => assert.fail("no step") }),
    (error) => error instanceof LayoutTooNew && error.message === `${layoutOf(at).client} is laid out by a newer harness (layout 2, this one knows 1): update harness`,
  );
  assert.ok(existsSync(cache));
});
