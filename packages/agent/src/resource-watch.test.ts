// What changed of what a session loaded: an instruction file replaced by a rename (an editor's
// write, `git checkout`) is told, whichever file of the rename the system's event names, or when no
// event comes at all (a watch that started late) at the next run's start; written back as it was,
// it is no change any more. The system's events are given by hand: their order is the test's.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ChangedResource } from "#protocol/state.ts";
import { ResourceWatch, type WatchDirectory } from "./resource-watch.ts";

/** A session in `cwd` that loaded the instruction files `agentsFiles` (those referenced among them). */
function sessionIn(cwd: string, agentsFiles: string[] = []): AgentSession {
  return {
    sessionManager: { getCwd: () => cwd },
    resourceLoader: {
      getSkills: () => ({ skills: [] }),
      getPrompts: () => ({ prompts: [] }),
      getExtensions: () => ({ extensions: [] }),
      getAgentsFiles: () => ({ agentsFiles: agentsFiles.map((path) => ({ path, content: "" })) }),
    },
  } as unknown as AgentSession;
}

/** Writes `text` to a temporary file beside `path` and renames it over `path`. */
function replace(path: string, text: string): void {
  writeFileSync(`${path}.tmp-write`, text);
  renameSync(`${path}.tmp-write`, path);
}

/**
 * A stand: a project with its AGENTS.md, and one it references outside (`referenced`); a watch whose
 * system events the test fires.
 */
function stand(): { project: string; referenced: string; told: ChangedResource[][]; watch: ResourceWatch; fire: (dir: string) => void; close: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "resource-watch-")));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  const referenced = join(root, "hosts", "AGENTS.md");
  mkdirSync(project);
  mkdirSync(agentDir);
  mkdirSync(join(root, "hosts"));
  writeFileSync(join(project, "AGENTS.md"), "Rule: the first. The hosts' rules: ../hosts/AGENTS.md.");
  writeFileSync(referenced, "Hosts' rule.");
  const told: ChangedResource[][] = [];
  const listeners = new Map<string, () => void>();
  const watchDirectory: WatchDirectory = (dir, listener) => {
    listeners.set(dir, listener);
    return { close: () => listeners.delete(dir) };
  };
  const watch = new ResourceWatch((changed) => told.push(changed), watchDirectory);
  watch.reset(sessionIn(project, [join(project, "AGENTS.md"), referenced]), agentDir);
  return {
    project,
    referenced,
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

    replace(join(project, "AGENTS.md"), "Rule: the first. The hosts' rules: ../hosts/AGENTS.md.");
    fire(project);
    assert.deepEqual(told.at(-1), []);
  } finally {
    close();
  }
});

test("a referenced instruction file is watched too; written again while changed, it is told again", () => {
  const { referenced, told, fire, close } = stand();
  try {
    replace(referenced, "Hosts' rule, second.");
    fire(dirname(referenced));
    assert.deepEqual(paths(told.at(-1)), [referenced]);
    assert.equal(told.at(-1)?.[0]?.kind, "instructions");
    const count = told.length;

    replace(referenced, "Hosts' rule, third.");
    fire(dirname(referenced));
    assert.equal(told.length, count + 1, "its new text is a change to tell");
    assert.deepEqual(paths(told.at(-1)), [referenced]);
    fire(dirname(referenced));
    assert.equal(told.length, count + 1, "the same text is not told again");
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
