// A document in its file: written whole (never half a file), its last good copy kept; an earlier
// format migrated and the earlier file kept; a newer one read-only; a broken file set aside, its last
// good copy restored or its initial state taken, and told; a shared file only read.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { REMOTES, WORKSPACE } from "#protocol/documents/kinds.ts";
import { DocumentFile, DocumentReadOnly } from "./document-file.ts";

function setup(): { dir: string; path: string; problems: DocumentProblem[]; file: DocumentFile<typeof WORKSPACE.schema> } {
  const dir = mkdtempSync(join(tmpdir(), "doc-"));
  const path = join(dir, "workspace.json");
  const problems: DocumentProblem[] = [];
  return { dir, path, problems, file: new DocumentFile(WORKSPACE, path, { report: (problem) => problems.push(problem) }) };
}

test("no file: the initial state; a write: the current format, the earlier content its last good copy", () => {
  const { path, file } = setup();
  assert.deepEqual(file.read(), { revision: 0, entries: [] });
  file.write({ revision: 1, entries: [] });
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: WORKSPACE.version, revision: 1, entries: [] });
  file.update((current) => ({ ...current, revision: current.revision + 1 }));
  assert.equal(file.read().revision, 2);
  assert.equal((JSON.parse(readFileSync(`${path}.bak`, "utf8")) as { revision: number }).revision, 1);
});

test("an earlier format: migrated, written in the current one, the earlier file kept", () => {
  const { path, file } = setup();
  writeFileSync(path, JSON.stringify({ revision: 5, tabs: [{ sessionId: "a", sessionFile: "/a", cwd: "/" }, { cwd: "/" }] }));
  assert.deepEqual(
    file.read().entries.map((entry) => (entry.kind === "session" ? entry.sessionId : "|")),
    ["a"],
  );
  assert.equal((JSON.parse(readFileSync(path, "utf8")) as { version: number }).version, WORKSPACE.version);
  assert.equal((JSON.parse(readFileSync(`${path}.v0.bak`, "utf8")) as { tabs: unknown[] }).tabs.length, 2);
});

test("a broken file: set aside, its last good copy restored and told; without one, its initial state", () => {
  const { dir, path, problems, file } = setup();
  file.write({ revision: 7, entries: [] });
  file.write({ revision: 8, entries: [] });
  writeFileSync(path, '{"version":2,"revision":8,"en'); // cut in the middle
  assert.equal(file.read().revision, 7, "the last good copy");
  assert.equal(problems[0]?.problem, "unparsable");
  assert.equal(problems[0]?.restored, "backup");
  assert.ok(problems[0]?.kept !== undefined && existsSync(problems[0].kept), "the broken file kept");
  assert.equal(file.read().revision, 7, "fixed: read again without a problem");
  assert.equal(problems.length, 1);

  const other = setup();
  writeFileSync(other.path, JSON.stringify({ version: 1, revision: "x", tabs: [] }));
  assert.deepEqual(other.file.read(), { revision: 0, entries: [] });
  assert.equal(other.problems[0]?.problem, "invalid");
  assert.equal(other.problems[0]?.restored, "initial");
  assert.ok(readdirSync(dir).some((name) => name.startsWith("workspace.json.corrupt-")));
});

test("a newer format: read-only, told once, never written over", () => {
  const { path, problems, file } = setup();
  writeFileSync(path, JSON.stringify({ version: 99, revision: 1, tabs: [] }));
  file.read();
  file.read();
  assert.equal(problems.length, 1);
  assert.equal(problems[0]?.problem, "newer");
  assert.throws(() => file.write({ revision: 2, entries: [] }), DocumentReadOnly);
  assert.equal((JSON.parse(readFileSync(path, "utf8")) as { version: number }).version, 99);
});

test("a shared file: migrated in memory only; a broken one is an error, left as it is", () => {
  const dir = mkdtempSync(join(tmpdir(), "doc-"));
  const path = join(dir, "remotes.json");
  writeFileSync(path, JSON.stringify([{ name: "w", ssh: "w" }]));
  const shared = new DocumentFile(REMOTES, path, { report: () => assert.fail("nothing to tell"), shared: true });
  assert.deepEqual(shared.read(), { remotes: [{ name: "w", ssh: "w" }] });
  assert.ok(Array.isArray(JSON.parse(readFileSync(path, "utf8"))), "not written back");
  writeFileSync(path, "{");
  assert.throws(() => shared.read(), /remotes\.json/);
  assert.equal(readFileSync(path, "utf8"), "{");
});
