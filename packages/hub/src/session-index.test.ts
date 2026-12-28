// The hub's index of session files (session-index.ts): what it lists is what pi's own session list
// says of the same files; it reads a file only when the file changed (its reads, as it tells them);
// a branch read once is kept until its file changes; a file removed leaves the list.

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { SessionIndex, type IndexRead } from "./session-index.ts";

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** A session of `cwd` with `turns` questions and answers; named when `name` is given. */
function session(root: string, cwd: string, turns: number, name?: string): SessionManager {
  const manager = SessionManager.create(cwd, cwdSessionsDir(root, resolve(cwd)));
  for (let turn = 0; turn < turns; turn += 1) {
    manager.appendMessage({ role: "user", content: [{ type: "text", text: `question ${turn} of ${cwd}` }], timestamp: 1_000 + turn });
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: `answer ${turn}` }], api: "openai-completions", provider: "test", model: "test", usage, stopReason: "stop", timestamp: 2_000 + turn } as never);
    if (turn === 0 && name !== undefined) {
      manager.appendSessionInfo(name);
    } else {
      // unnamed, or named already
    }
  }
  return manager;
}

function fixture(): { root: string; projects: string[]; managers: SessionManager[] } {
  const root = mkdtempSync(join(tmpdir(), "session-index-"));
  const projects = [join(root, "project-a"), join(root, "project-b")];
  const managers = [session(root, projects[0] ?? "", 2, "named"), session(root, projects[0] ?? "", 3), session(root, projects[1] ?? "", 1)];
  // a branch: back to the first answer, a new question from there
  const branched = managers[1];
  assert.ok(branched !== undefined);
  branched.branch(branched.getBranch()[1]?.id ?? "");
  branched.appendMessage({ role: "user", content: [{ type: "text", text: "another way" }], timestamp: 9_000 });
  return { root, projects, managers };
}

test("the index lists what pi's own session list says of the same files", async () => {
  const { root, projects } = fixture();
  const index = new SessionIndex(root);
  const pi = (await Promise.all(projects.map((project) => SessionManager.listAll(cwdSessionsDir(root, resolve(project)))))).flat();
  const expected = pi
    .map((info) => ({ id: info.id, path: info.path, cwd: info.cwd, ...(info.name !== undefined ? { name: info.name } : {}), created: info.created.getTime(), modified: info.modified.getTime(), messageCount: info.messageCount, firstMessage: info.firstMessage }))
    .sort((a, b) => b.modified - a.modified);
  const listed = (await index.list()).map(({ mtime: _mtime, ...summary }) => summary);
  assert.deepEqual(listed, expected);

  const ofA = await index.list({ dir: cwdSessionsDir(root, resolve(projects[0] ?? "")), cwd: projects[0] ?? "" });
  assert.deepEqual(
    ofA.map((summary) => summary.id),
    expected.filter((info) => info.cwd === projects[0]).map((info) => info.id),
  );
  rmSync(root, { recursive: true, force: true });
});

test("a session with its own subagent's mark is a subagent's; a fork is not, though it copied the mark; a mark written later is read", async () => {
  const root = mkdtempSync(join(tmpdir(), "session-index-"));
  const project = join(root, "project");
  const mark = (manager: SessionManager, name: string): void => {
    manager.appendCustomEntry(ENTRY_TYPES.subagent.type, writeEntry(ENTRY_TYPES.subagent, { name, parent: "/parent.jsonl", session: manager.getSessionId() }));
  };
  const marked = session(root, project, 1);
  mark(marked, "mapper");
  const plain = session(root, project, 1);
  const later = session(root, project, 1);
  const copied = SessionManager.forkFrom(marked.getSessionFile() ?? "", project, cwdSessionsDir(root, resolve(project)));
  const forked = SessionManager.forkFrom(plain.getSessionFile() ?? "", project, cwdSessionsDir(root, resolve(project)));
  const index = new SessionIndex(root);
  const subagentOf = async (manager: SessionManager): Promise<boolean | undefined> => (await index.list()).find((summary) => summary.path === manager.getSessionFile())?.subagent;

  assert.equal(await subagentOf(marked), true);
  assert.equal(await subagentOf(plain), undefined);
  assert.equal(await subagentOf(copied), undefined, "a fork of a subagent's session carries its mark, not its own");
  assert.equal(await subagentOf(forked), undefined, "a fork (parentSession, no mark) is the operator's");
  assert.equal(await subagentOf(later), undefined);
  mark(later, "late");
  assert.equal(await subagentOf(later), true, "the changed file read again");
  rmSync(root, { recursive: true, force: true });
});

test("a file is read again only when it changed; a branch is kept until then; a file removed leaves the list", async () => {
  const { root, managers } = fixture();
  const reads: IndexRead[] = [];
  const index = new SessionIndex(root, (read) => reads.push(read));
  const files = managers.map((manager) => manager.getSessionFile() ?? "");

  assert.equal((await index.list()).length, 3);
  assert.deepEqual(reads.map((read) => read.what).sort(), ["summary", "summary", "summary"]);

  reads.length = 0;
  await index.list();
  assert.deepEqual([...reads], [], "nothing changed: nothing read");

  const branch = index.branch(files[1] ?? "");
  assert.equal(branch?.at(-1)?.id, managers[1]?.getLeafId());
  assert.equal(index.branch(files[1] ?? ""), branch, "the branch kept");
  assert.deepEqual([...reads], [{ path: files[1], what: "branch" }]);

  // one session goes on: only it is read again, its branch too
  reads.length = 0;
  managers[0]?.appendMessage({ role: "user", content: [{ type: "text", text: "and then?" }], timestamp: 5_000 });
  const after = await index.list();
  assert.deepEqual([...reads], [{ path: files[0], what: "summary" }]);
  assert.equal(after.find((summary) => summary.path === files[0])?.messageCount, 5);

  reads.length = 0;
  appendFileSync(files[1] ?? "", "");
  managers[1]?.appendMessage({ role: "user", content: [{ type: "text", text: "more" }], timestamp: 9_500 });
  assert.equal(index.branch(files[1] ?? "")?.at(-1)?.id, managers[1]?.getLeafId(), "the changed file's branch read again");
  assert.deepEqual(reads.map((read) => read.what), ["summary", "branch"]);

  rmSync(files[2] ?? "");
  assert.deepEqual((await index.list()).map((summary) => summary.path).sort(), [files[0], files[1]].sort());
  assert.equal(index.branch(files[2] ?? ""), undefined);
  rmSync(root, { recursive: true, force: true });
});
