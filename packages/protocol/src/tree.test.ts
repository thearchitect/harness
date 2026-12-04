// The tree's list from a session's entries: depth first, indented where it branches, labels and the
// current point marked; a session as long as fifty thousand entries — a tree as deep — is no harder
// than a short one, and its rows are plain to send.

import assert from "node:assert/strict";
import { test } from "node:test";
import { treeRows, type TreeEntry } from "./tree.ts";

const user = (id: string, parentId: string | null, text: string): TreeEntry => ({ id, parentId, type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const answer = (id: string, parentId: string | null, text: string): TreeEntry => ({ id, parentId, type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });

test("a linear session of 50 000 entries: a row for each, none indented, rows plain to send", () => {
  const entries: TreeEntry[] = [];
  for (let index = 0; index < 50_000; index += 1) {
    entries.push(index % 2 === 0 ? user(`e${index}`, index === 0 ? null : `e${index - 1}`, `question ${index}`) : answer(`e${index}`, `e${index - 1}`, `answer ${index}`));
  }
  const rows = treeRows(entries, "e49999");
  assert.equal(rows.length, 50_000);
  assert.deepEqual(rows[0], { id: "e0", depth: 0, line: "› question 0", current: false });
  assert.deepEqual(rows.at(-1), { id: "e49999", depth: 0, line: "  answer 49999", current: true });
  assert.ok(JSON.stringify(rows).length > 0);
});

test("a branch indents its children, in the order of the entries; labels and other entries as pi lists them", () => {
  const entries: TreeEntry[] = [
    { id: "h", parentId: null, type: "model_change" },
    user("u1", "h", "first\nmore"),
    answer("a1", "u1", "reply"),
    user("u2", "a1", "one way"),
    user("u3", "a1", "another way"),
    answer("a3", "u3", ""),
    { id: "s", parentId: "u3", type: "branch_summary", summary: "what was there" },
    user("orphan", "gone", "lost parent"),
  ];
  assert.deepEqual(treeRows(entries, "u2", new Map([["u3", "try"]])), [
    { id: "u1", depth: 0, line: "› first", current: false },
    { id: "a1", depth: 0, line: "  reply", current: false },
    { id: "u2", depth: 1, line: "› one way", current: true },
    { id: "u3", depth: 1, line: "› another way", label: "try", current: false },
    { id: "s", depth: 2, line: "≡ what was there", current: false },
    { id: "orphan", depth: 0, line: "› lost parent", current: false },
  ]);
});
