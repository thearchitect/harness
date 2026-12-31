// A session's workspace named the same from its header (the agent) and from the index's id and time
// (the hub); the commands' log directories recognised by the form that names them, never a task
// file or another's folder beside them.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { AGENT_WORKSPACE_DIR, commandLogDir, isCommandLogDir, sessionWorkspaceRoot } from "./session-workspace.ts";

test("the workspace from a session's header and from its creation time as the index keeps it is one path", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "workspace-"));
  const header = { id: "01a2cd6c-e140-7200-b807-a2ffbd56b343", timestamp: "2026-12-31T23:46:12.345Z" };
  const fromHeader = await sessionWorkspaceRoot(cwd, header);
  const fromIndex = await sessionWorkspaceRoot(cwd, { id: header.id, timestamp: new Date(new Date(header.timestamp).getTime()).toISOString() });
  assert.equal(fromIndex, fromHeader);
  assert.equal(join(fromHeader, "..", ".."), realpathSync(cwd));
  assert.equal(basename(join(fromHeader, "..")), AGENT_WORKSPACE_DIR);
  assert.match(basename(fromHeader), new RegExp(`^\\d{4}-\\d{2}-\\d{2}--\\d{2}-\\d{2}--${header.id}$`));
});

test("a command's log directory is known by the form that names it; task files and other folders are not", () => {
  for (const kind of ["bash", "tasks"] as const) {
    assert.ok(isCommandLogDir(basename(commandLogDir("/w", kind, "toolu_01ABCDEFGHIJKLMNOP"))));
    assert.ok(isCommandLogDir(basename(commandLogDir("/w", kind, "c1"))));
  }
  for (const name of ["110-log-retention.md", "110-log-retention.plan.md", "notes", "1795000000000", "1795000000000-", "17950000000-abcdefgh", "1795000000000-abcdefghi"]) {
    assert.equal(isCommandLogDir(name), false, name);
  }
});
