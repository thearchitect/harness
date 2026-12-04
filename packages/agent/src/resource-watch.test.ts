// What changed of what a session loaded: an instruction file replaced by a rename (an editor's
// write, `git checkout`) is told, whichever file of the rename the system's event names, or when no
// event comes at all (a watch that started late) at the next run's start; written back as it was,
// it is no change any more. The system's events are given by hand: their order is the test's.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ChangedResource } from "#protocol/state.ts";
import { ResourceWatch, type WatchDirectory } from "./resource-watch.ts";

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

/** A stand: a project with its AGENTS.md, a watch whose system events the test fires. */
function stand(): { project: string; told: ChangedResource[][]; watch: ResourceWatch; fire: (dir: string) => void; close: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "resource-watch-")));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  mkdirSync(project);
  mkdirSync(agentDir);
  writeFileSync(join(project, "AGENTS.md"), "Rule: the first.");
  const told: ChangedResource[][] = [];
  const listeners = new Map<string, () => void>();
  const watchDirectory: WatchDirectory = (dir, listener) => {
    listeners.set(dir, listener);
    return { close: () => listeners.delete(dir) };
  };
  const watch = new ResourceWatch((changed) => told.push(changed), watchDirectory);
  watch.reset(sessionIn(project), agentDir);
  return {
    project,
    told,
    watch,
    fire: (dir) => {
      const listener = listeners.get(dir);
      assert.ok(listener !== undefined, `${dir} is watched`);
      listener();
    },
    close: () => {
      watch.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const paths = (changed: ChangedResource[] | undefined): string[] => (changed ?? []).map((resource) => resource.path);

test("an instruction file replaced by a rename is told changed at the directory's event; back as it was, it is not", () => {
  const { project, told, fire, close } = stand();
  try {
    assert.deepEqual(told, [[]], "nothing changed when the session loaded it");
    replace(join(project, "AGENTS.md"), "Rule: the second.");
    fire(project); // whichever file it names, or none: the directory's files are read again
    // one file, whatever names a case-insensitive filesystem opens it by
    const last: ChangedResource[] = told.at(-1) ?? [];
    assert.deepEqual(paths(last), ["AGENTS.md"]);
    assert.equal(last[0]?.kind, "instructions");

    replace(join(project, "AGENTS.md"), "Rule: the first.");
    fire(project);
    assert.deepEqual(told.at(-1), []);
  } finally {
    close();
  }
});

test("a change no event told (a watch that started late) shows at the next run's start, once", () => {
  const { project, told, watch, close } = stand();
  try {
    replace(join(project, "AGENTS.md"), "Rule: changed before the watch ran.");
    watch.recheck();
    assert.deepEqual(paths(told.at(-1)), ["AGENTS.md"]);
    const count = told.length;
    watch.recheck();
    assert.equal(told.length, count, "the same list is not told again");
  } finally {
    close();
  }
});
