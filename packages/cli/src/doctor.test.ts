// harness doctor: a whole home has no errors; a broken document is an error that --fix restores from
// its last good copy; a session's cut line, an orphan entry and harness's entry of a newer format are
// told; a lock of a process that is gone is removed by --fix.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encode } from "#protocol/documents/document.ts";
import { WORKSPACE } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { doctor } from "./doctor.ts";

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "doctor-"));
  const layout = layoutOf(dir);
  for (const sub of [layout.hub, layout.agent, layout.sessions, layout.locks, layout.client]) {
    mkdirSync(sub, { recursive: true });
  }
  return dir;
}

test("a whole home: no errors", () => {
  const dir = home();
  writeFileSync(layoutOf(dir).workspace, JSON.stringify(encode(WORKSPACE, { revision: 1, entries: [] })));
  assert.deepEqual(
    doctor(dir, undefined, false).filter((finding) => finding.level !== "ok"),
    [],
  );
});

test("a broken document: an error; --fix restores its last good copy", () => {
  const dir = home();
  const path = layoutOf(dir).workspace;
  writeFileSync(`${path}.bak`, JSON.stringify(encode(WORKSPACE, { revision: 3, entries: [] })));
  writeFileSync(path, `{"version":${WORKSPACE.version},"rev`);
  assert.ok(doctor(dir, undefined, false).some((finding) => finding.path === path && finding.level === "error"));
  const fixed = doctor(dir, undefined, true).find((finding) => finding.path === path);
  assert.equal(fixed?.fixed, "its last good copy restored");
  assert.equal((JSON.parse(readFileSync(path, "utf8")) as { revision: number }).revision, 3);
});

test("a session: a broken line, an entry without its parent, harness's entry of a newer format", () => {
  const dir = home();
  const path = join(layoutOf(dir).sessions, "s.jsonl");
  writeFileSync(
    path,
    [
      JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "t", cwd: "/" }),
      JSON.stringify({ type: "message", id: "a", parentId: null }),
      "{ broken",
      JSON.stringify({ type: "message", id: "b", parentId: "nowhere" }),
      JSON.stringify({ type: "custom", id: "c", parentId: "a", customType: "harness-mode", data: { v: 9, mode: "plan" } }),
      "",
    ].join("\n"),
  );
  const found = doctor(dir, undefined, false).filter((finding) => finding.path === path);
  assert.ok(found.some((finding) => finding.what.startsWith("line 3 is cut short or broken") && finding.level === "error"));
  assert.ok(found.some((finding) => finding.what.includes("its parent nowhere")));
  assert.ok(found.some((finding) => finding.what.includes("harness-mode: format 9") && finding.level === "warning"));
});

test("a lock of a process that is gone: --fix removes it", () => {
  const dir = home();
  const lock = join(layoutOf(dir).locks, "s.lock");
  writeFileSync(lock, "999999");
  assert.ok(doctor(dir, undefined, false).some((finding) => finding.path === lock && finding.fixed === undefined));
  assert.equal(doctor(dir, undefined, true).find((finding) => finding.path === lock)?.fixed, "removed");
  assert.ok(!existsSync(lock));
});
