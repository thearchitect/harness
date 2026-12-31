// Every format harness released stays readable: each document's and entry's fixtures of every
// version (tests/fixtures/documents.json, entries.json) decode to the current format, which encodes
// and decodes to itself; a version has its migration and its fixture; a newer format and a value of
// the wrong shape are told, never read.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, encode } from "./document.ts";
import { DETAIL_TYPES, ENTRY_TYPES, readEntry, shownFileOf, writeEntry, type EntryDef } from "./entries.ts";
import { CLIENT_SETTINGS, DOCUMENTS, HUB_SETTINGS, WORKSPACE, REMOTES, WINDOW } from "./kinds.ts";

const fixtures = (name: string): Record<string, Record<string, unknown>> => JSON.parse(readFileSync(new URL(`../../../../tests/fixtures/${name}`, import.meta.url), "utf8")) as Record<string, Record<string, unknown>>;

test("every document: a fixture of every format from 0 to its current, each decoding to the current format and back", () => {
  const all = fixtures("documents.json");
  assert.deepEqual(Object.keys(all).sort(), DOCUMENTS.map((def) => def.kind).sort(), "a fixture set for every kind, none for an unknown one");
  for (const def of DOCUMENTS) {
    const versions = all[def.kind] ?? {};
    for (let version = 0; version <= def.version; version += 1) {
      assert.ok(String(version) in versions, `${def.kind}: no fixture of format ${version}`);
    }
    for (const [version, raw] of Object.entries(versions)) {
      const decoded = decode(def, raw);
      assert.ok(decoded.ok, `${def.kind} format ${version}: ${decoded.ok ? "" : decoded.detail}`);
      assert.equal(decoded.from, Number(version));
      const again = decode(def, JSON.parse(JSON.stringify(encode(def, decoded.value))));
      assert.ok(again.ok && again.from === def.version);
      assert.deepEqual(again.value, decoded.value, `${def.kind} format ${version}: the same after a write`);
    }
    const initial = decode(def, encode(def, def.initial()));
    assert.ok(initial.ok, `${def.kind}: its initial state is of its format`);
  }
});

test("hub settings of format 1: the providers' proxy's token joins its address as its user; a token alone goes", () => {
  const joined = decode(HUB_SETTINGS, { version: 1, "agents.proxy": { enabled: true, url: "themakers-proxy+https://proxy.example", token: "t/k" } });
  assert.ok(joined.ok);
  assert.deepEqual(joined.value["agents.proxy"], { enabled: true, url: "themakers-proxy+https://t%2Fk@proxy.example" });
  const alone = decode(HUB_SETTINGS, { version: 1, "agents.proxy": { enabled: false, token: "t" } });
  assert.ok(alone.ok);
  assert.deepEqual(alone.value["agents.proxy"], { enabled: false });
  const none = decode(HUB_SETTINGS, { version: 1, "log.level": "info" });
  assert.ok(none.ok);
  assert.deepEqual(none.value, { "log.level": "info" });
});

test("client settings of format 1: an action's one key becomes its own keys' list, beside its default", () => {
  const settings = decode(CLIENT_SETTINGS, { version: 1, "keys.tabs.new": "t", "ui.theme": "dark" });
  assert.ok(settings.ok);
  assert.deepEqual(settings.value["keys.tabs.new"], ["t"]);
  assert.equal(settings.value["ui.theme"], "dark");
});

test("client settings of format 3: the servers each hub was allowed become those withheld from it, the old default the browser alone", () => {
  const settings = decode(CLIENT_SETTINGS, { version: 3, "mcp.offerTo": { far: [], near: ["browser"], other: ["lightpanda"] }, "ui.theme": "dark" });
  assert.ok(settings.ok);
  assert.deepEqual(settings.value, { "ui.theme": "dark", "mcp.withheldFrom": { far: ["browser"], other: ["browser"] } });
  const none = decode(CLIENT_SETTINGS, { version: 3, "mcp.offerTo": { near: ["browser"] } });
  assert.ok(none.ok);
  assert.deepEqual(none.value, {});
});

test("client settings of format 4: the transcript's cache of blocks goes, every other key stays", () => {
  const settings = decode(CLIENT_SETTINGS, { version: 4, "ui.transcript.cacheBlocks": 200, "ui.theme": "dark", "keys.tabs.new": ["t"], "mcp.withheldFrom": { far: ["browser"] } });
  assert.ok(settings.ok);
  assert.equal(settings.from, 4);
  assert.deepEqual(settings.value, { "ui.theme": "dark", "keys.tabs.new": ["t"], "mcp.withheldFrom": { far: ["browser"] } });
});

test("the formats before versions: a workspace's tab without its session goes, a list becomes its document", () => {
  const workspace = decode(WORKSPACE, { tabs: [{ sessionId: "a", sessionFile: "/a", cwd: "/" }, { cwd: "/" }] });
  assert.ok(workspace.ok);
  assert.deepEqual(workspace.value, { revision: 0, entries: [{ kind: "session", sessionId: "a", sessionFile: "/a", cwd: "/" }] });
  const remotes = decode(REMOTES, [{ name: "w", ssh: "w" }]);
  assert.ok(remotes.ok);
  assert.deepEqual(remotes.value, { remotes: [{ name: "w", ssh: "w" }] });
  const window = decode(WINDOW, { version: 1, tabs: { x: "anything" } });
  assert.ok(window.ok);
  assert.deepEqual(window.value, { tabs: {} }, "an earlier window's view starts anew");
});

test("a workspace of format 1: its tabs become sessions' entries in their order, with no separator", () => {
  const tab = { sessionId: "a", sessionFile: "/a", cwd: "/", seen: 5, draft: { text: "next", at: 4 } };
  const workspace = decode(WORKSPACE, { version: 1, revision: 9, tabs: [tab, { sessionId: "b", sessionFile: "/b", cwd: "/" }] });
  assert.ok(workspace.ok);
  assert.equal(workspace.from, 1);
  assert.deepEqual(workspace.value, { revision: 9, entries: [{ kind: "session", ...tab }, { kind: "session", sessionId: "b", sessionFile: "/b", cwd: "/" }] });
});

test("a workspace of format 2: its entries as they were, no separator named; format 3 keeps a separator's name, never an empty one", () => {
  const entries = [{ kind: "session", sessionId: "a", sessionFile: "/a", cwd: "/" }, { kind: "separator", id: "s1" }, { kind: "session", sessionId: "b", sessionFile: "/b", cwd: "/" }];
  const workspace = decode(WORKSPACE, { version: 2, revision: 4, entries });
  assert.ok(workspace.ok);
  assert.equal(workspace.from, 2);
  assert.deepEqual(workspace.value, { revision: 4, entries });
  const named = decode(WORKSPACE, { version: 3, revision: 5, entries: [{ kind: "separator", id: "s1", name: "later" }] });
  assert.ok(named.ok);
  assert.deepEqual(named.value.entries, [{ kind: "separator", id: "s1", name: "later" }]);
  assert.equal(decode(WORKSPACE, { version: 3, revision: 5, entries: [{ kind: "separator", id: "s1", name: "" }] }).ok, false, "an empty name is no name");
});

test("a newer format is not read; a value of the wrong shape says what and where", () => {
  const newer = decode(WORKSPACE, { version: WORKSPACE.version + 1, revision: 1, entries: [] });
  assert.equal(newer.ok, false);
  assert.equal(newer.ok ? "" : newer.problem, "newer");
  const wrong = decode(WORKSPACE, { version: WORKSPACE.version, revision: "x", entries: [] });
  assert.equal(wrong.ok, false);
  assert.match(wrong.ok ? "" : wrong.detail, /revision/);
  const notObject = decode(WORKSPACE, "text");
  assert.equal(notObject.ok ? "" : notObject.problem, "invalid");
  assert.throws(() => encode(WORKSPACE, { revision: "x" } as never), /workspace/);
});

test("every entry and result detail: a fixture of every format, each read in the current one; written with its version", () => {
  const all = fixtures("entries.json");
  const defs: EntryDef[] = [...Object.values(ENTRY_TYPES), ...Object.values(DETAIL_TYPES)];
  assert.deepEqual(Object.keys(all).sort(), defs.map((def) => def.type).sort());
  for (const def of defs) {
    const versions = all[def.type] ?? {};
    for (let version = 0; version <= def.version; version += 1) {
      assert.ok(String(version) in versions, `${def.type}: no fixture of format ${version}`);
    }
    for (const [version, data] of Object.entries(versions)) {
      const read = readEntry(def, data);
      assert.ok(read.ok, `${def.type} format ${version}: ${read.ok ? "" : read.detail}`);
      assert.ok(!("v" in (read.value as object)), "the version is the format's, not the value's");
      const again = readEntry(def, writeEntry(def, read.value as object));
      assert.deepEqual(again.ok ? again.value : undefined, read.value);
    }
  }
  const newer = readEntry(ENTRY_TYPES.task, { v: 99, task: {} });
  assert.equal(newer.ok ? "" : newer.problem, "newer");
});

test("a task of the formats before result modes has its end handled in PLAN, notify gone; an event of them is PLAN's and told already", () => {
  const task = readEntry(ENTRY_TYPES.task, { v: 1, task: { id: "t1", kind: "command", state: "done", startedAt: 1, notify: "wake" } });
  assert.deepEqual(task.ok ? task.value : undefined, { task: { id: "t1", kind: "command", state: "done", startedAt: 1, resultMode: "plan" } });
  const event = readEntry(ENTRY_TYPES.event, { v: 1, id: "e1", at: 1, source: "ci", text: "x" });
  assert.deepEqual(event.ok ? event.value : undefined, { id: "e1", at: 1, source: "ci", text: "x", mode: "plan", deliver: false });
  const mode = readEntry(ENTRY_TYPES.mode, { v: 1, mode: "build" });
  assert.deepEqual(mode.ok ? mode.value : undefined, { mode: "build" });
});

test("SIMPLE of earlier harnesses reads as BUILD: a run's mode, its end, a task's result and a subagent's mode, an event's", () => {
  const mode = readEntry(ENTRY_TYPES.mode, { v: 2, mode: "simple" });
  assert.deepEqual(mode.ok ? mode.value : undefined, { mode: "build" });
  const finished = readEntry(ENTRY_TYPES.finished, { v: 1, mode: "simple" });
  assert.deepEqual(finished.ok ? finished.value : undefined, { mode: "build" });
  const task = readEntry(ENTRY_TYPES.task, { v: 2, task: { id: "t1", kind: "subagent", state: "done", startedAt: 1, resultMode: "simple", facts: { session: "s", mode: "simple" } } });
  assert.deepEqual(task.ok ? task.value : undefined, { task: { id: "t1", kind: "subagent", state: "done", startedAt: 1, resultMode: "build", facts: { session: "s", mode: "build" } } });
  const event = readEntry(ENTRY_TYPES.event, { v: 2, id: "e1", at: 1, source: "ci", text: "x", mode: "simple", deliver: true });
  assert.deepEqual(event.ok ? event.value : undefined, { id: "e1", at: 1, source: "ci", text: "x", mode: "build", deliver: true });
  // PLAN and BUILD as they were
  const plan = readEntry(ENTRY_TYPES.mode, { v: 2, mode: "plan" });
  assert.deepEqual(plan.ok ? plan.value : undefined, { mode: "plan" });
});

test("the file a result shows: display_file's card and its text's file; an older send_file's as a card; display_file of format 1 names none", () => {
  const file = { path: "/p/report.pdf", name: "report.pdf", size: 2048, modified: 1798600000000, type: "application/pdf" };
  assert.deepEqual(shownFileOf("display_file", { v: 2, kind: "file", path: "report.pdf", file }), { kind: "file", file });
  assert.deepEqual(shownFileOf("display_file", { v: 2, kind: "text", path: "a.md", text: "# A", file: { ...file, name: "a.md", type: "text/markdown" } })?.kind, "text");
  assert.equal(shownFileOf("display_file", { v: 1, kind: "text", path: "/p/a.md", text: "# A" }), undefined, "format 1: shown, no file of the hub named");
  assert.equal(shownFileOf("display_file", { v: 2, kind: "file", path: "report.pdf", file }, true), undefined, "a failed call");
  assert.equal(shownFileOf("display_file", { v: 3, kind: "file", path: "report.pdf", file }), undefined, "a newer format");
  assert.deepEqual(
    shownFileOf("send_file", { v: 1, path: "/p/b.zip", name: "b.zip", size: 10, comment: "Your archive" }),
    { kind: "file", file: { path: "/p/b.zip", name: "b.zip", size: 10, type: "application/zip" }, comment: "Your archive" },
    "send_file v1: a card, its type by its name, no time",
  );
  assert.deepEqual(shownFileOf("send_file", { path: "/p/a.bin", name: "a.bin" }), { kind: "file", file: { path: "/p/a.bin", name: "a.bin", size: 0, type: "application/octet-stream" } }, "format 0: no size");
  assert.equal(shownFileOf("read", { v: 2, kind: "file", path: "x", file }), undefined, "another tool's");
});
