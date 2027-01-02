// The instruction files those pi reads reference: found by their paths in the text (a markdown
// link, backticks, a bare path; `~/` from home, relative from the naming file's directory), each
// right after the file that names it, those they name in turn; a file once by its real path (a
// CLAUDE.md linked to an AGENTS.md either way is one file, a cycle ends); a name without a file, a
// URL, adds nothing; pi's files stay as they are. A file that is there but cannot be read is a
// problem (a referenced one, and one pi looks for in its directories), never a name without a file.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { unreadInPiDirectories, withReferenced, type InstructionFile } from "./referenced-instructions.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "referenced-instructions-")));
after(() => rmSync(root, { recursive: true, force: true }));

function file(path: string, content: string): InstructionFile {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
  return { path: join(root, path), content };
}

const relativePaths = (files: InstructionFile[]): string[] => files.map((one) => one.path.slice(root.length + 1));

test("referenced files follow the file that names them, those they name in turn; a file once", () => {
  const home = join(root, "home");
  file("home/tools/remote/AGENTS.md", "Remote's rules.");
  file("work/other/CLAUDE.local.md", "Other's rules: the hosts' are [here](hosts/AGENTS.md); see the project's `../project/AGENTS.md` again.");
  file("work/other/hosts/AGENTS.md", "Hosts' rules.");
  const project = file(
    "work/project/AGENTS.md",
    [
      "The rules of the parts: `docs/AGENTS.md`, [other](../other/CLAUDE.local.md), ~/tools/remote/AGENTS.md.",
      "Not files: missing/AGENTS.md, https://example.com/AGENTS.md, this AGENTS.md itself.",
    ].join("\n"),
  );
  file("work/project/docs/AGENTS.md", "Docs' rules.");
  const above = file("work/AGENTS.md", "The work's rules.");

  const files = withReferenced([above, project], home);
  assert.deepEqual(relativePaths(files), [
    "work/AGENTS.md",
    "work/project/AGENTS.md",
    "work/project/docs/AGENTS.md",
    "work/other/CLAUDE.local.md",
    "work/other/hosts/AGENTS.md",
    "home/tools/remote/AGENTS.md",
  ]);
  assert.equal(files[0], above, "pi's files as they are");
  assert.equal(files[2]?.content, "Docs' rules.");
});

test("a CLAUDE.md linked to an AGENTS.md, either way, is one file", () => {
  const one = file("linked/one/AGENTS.md", "One's rules.");
  symlinkSync(join(root, "linked/one/AGENTS.md"), join(root, "linked/one/CLAUDE.md"));
  file("linked/two/CLAUDE.md", "Two's rules.");
  symlinkSync(join(root, "linked/two/CLAUDE.md"), join(root, "linked/two/AGENTS.md"));
  const top = file("linked/AGENTS.md", "See one/CLAUDE.md, two/AGENTS.md and two/CLAUDE.md.");

  const files = withReferenced([one, top], join(root, "home"));
  assert.deepEqual(relativePaths(files), ["linked/one/AGENTS.md", "linked/AGENTS.md", "linked/two/AGENTS.md"]);
  assert.equal(files[2]?.content, "Two's rules.");
});

test("a referenced file there but unreadable is a problem, once; a name without a file is none", () => {
  const unread = file("unread/AGENTS.locked.md", "Locked.");
  chmodSync(unread.path, 0o000);
  const top = file("unread/AGENTS.md", "See `AGENTS.locked.md`, [again](AGENTS.locked.md) and `AGENTS.none.md`.");
  const problems: string[] = [];
  const files = withReferenced([top], join(root, "home"), problems);
  chmodSync(unread.path, 0o644);
  assert.deepEqual(relativePaths(files), ["unread/AGENTS.md"]);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", new RegExp(`^instruction file ${unread.path}: not read: EACCES`));
});

test("a file pi looks for in a directory, there but unreadable, is a problem; one pi read, or none there, is not", () => {
  const locked = file("pi/locked/AGENTS.md", "Locked.");
  const read = file("pi/read/AGENTS.md", "Read.");
  mkdirSync(join(root, "pi", "empty"), { recursive: true });
  chmodSync(locked.path, 0o000);
  const problems = unreadInPiDirectories([dirname(locked.path), dirname(read.path), join(root, "pi", "empty")], [read]);
  chmodSync(locked.path, 0o644);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", new RegExp(`^instruction file ${locked.path}: not read: EACCES`));
});
