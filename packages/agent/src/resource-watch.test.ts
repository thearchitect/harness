// What changed of what a session loaded: an instruction file replaced by a rename (an editor's
// write, `git checkout`) is told, whichever file of the rename the system's event names; written
// back as it was, it is no change any more.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ChangedResource } from "#protocol/state.ts";
import { ResourceWatch } from "./resource-watch.ts";

function sessionIn(cwd: string): AgentSession {
  return {
    sessionManager: { getCwd: () => cwd },
    resourceLoader: { getSkills: () => ({ skills: [] }), getPrompts: () => ({ prompts: [] }), getExtensions: () => ({ extensions: [] }) },
  } as unknown as AgentSession;
}

/** Writes `text` to a temporary file beside `path` and renames it over `path`. */
function replace(path: string, text: string): void {
  writeFileSync(`${path}.tmp-write`, text);
  renameSync(`${path}.tmp-write`, path);
}

test("an instruction file replaced by a rename is told changed; back as it was, it is not", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "resource-watch-")));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  mkdirSync(project);
  mkdirSync(agentDir);
  writeFileSync(join(project, "AGENTS.md"), "Rule: the first.");
  const told: ChangedResource[][] = [];
  const waiters: (() => void)[] = [];
  const watch = new ResourceWatch((changed) => {
    told.push(changed);
    waiters.splice(0).forEach((resolve) => resolve());
  });
  const next = (predicate: (changed: ChangedResource[]) => boolean): Promise<void> =>
    new Promise((resolve) => {
      const check = (): void => (predicate(told.at(-1) ?? []) ? resolve() : void waiters.push(check));
      check();
    });
  try {
    watch.reset(sessionIn(project), agentDir);
    await next((changed) => changed.length === 0);

    replace(join(project, "AGENTS.md"), "Rule: the second.");
    await next((changed) => changed.some((resource) => resource.path === "AGENTS.md" && resource.kind === "instructions"));
    // one file, whatever names a case-insensitive filesystem opens it by
    assert.deepEqual(
      (told.at(-1) ?? []).map((resource) => resource.path),
      ["AGENTS.md"],
    );

    replace(join(project, "AGENTS.md"), "Rule: the first.");
    await next((changed) => changed.length === 0);
  } finally {
    watch.close();
    rmSync(root, { recursive: true, force: true });
  }
});
