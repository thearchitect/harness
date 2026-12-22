// The chat's completion, one model for every client: mentions complete from the hub's paths
// (directories stay open, files end the mention), commands by pi's matching (a skill by its bare
// name), a path by Tab; Enter on a command name sends it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, inCommandName, opens, submitsOnEnter, suggest, type CompletionSource } from "./completion.ts";

function source(paths: string[] = ["src/", "src.md"]): CompletionSource & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    commands: async () => [
      { name: "tree", description: "the tree" },
      { name: "model", description: "choose" },
      { name: "skill:testing", description: "tests" },
    ],
    arguments: (command) => (command === "panel" ? ["proxy", "proxy.address", "logs"].map((value) => ({ value, label: value })) : []),
    files: async (prefix) => {
      asked.push(prefix);
      return paths;
    },
  };
}

test("a mention completes from the hub's paths; a directory stays open, a file ends the mention", async () => {
  const from = source();
  const found = await suggest({ lines: ["look at @sr"], line: 0, col: 11 }, from, false);
  assert.deepEqual(from.asked, ["sr"]);
  assert.equal(found?.prefix, "@sr");
  assert.equal(found?.kind, "files");
  assert.deepEqual(found?.items.map((item) => item.label), ["src/", "src.md"]);
  assert.deepEqual(apply({ lines: ["look at @sr"], line: 0, col: 11 }, { value: "@src/", label: "src/" }, "@sr"), { lines: ["look at @src/"], line: 0, col: 13 });
  assert.deepEqual(apply({ lines: ["look at @sr now"], line: 0, col: 11 }, { value: "@src.md", label: "src.md" }, "@sr"), { lines: ["look at @src.md  now"], line: 0, col: 16 });
});

test("a command's argument: what it takes, while it is typed; none for a command that takes none", async () => {
  const from = source();
  const field = { lines: ["/panel pro"], line: 0, col: 10 };
  assert.ok(opens(field));
  const found = await suggest(field, from, false);
  assert.deepEqual({ prefix: found?.prefix, kind: found?.kind, items: found?.items.map((item) => item.value) }, { prefix: "pro", kind: "arguments", items: ["proxy", "proxy.address"] });
  assert.deepEqual(apply(field, { value: "proxy", label: "proxy" }, "pro").lines, ["/panel proxy "]);
  assert.ok(!submitsOnEnter(field, "pro"), "Enter puts it in");
  assert.equal(await suggest({ lines: ["/tree pro"], line: 0, col: 9 }, from, false), undefined);
});

test("commands: fuzzy, a skill by its bare name; the name and a space go in; Enter sends it", async () => {
  const from = source();
  const found = await suggest({ lines: ["/tr"], line: 0, col: 3 }, from, false);
  assert.equal(found?.items[0]?.value, "tree");
  assert.ok((await suggest({ lines: ["/test"], line: 0, col: 5 }, from, false))?.items.some((item) => item.value === "skill:testing"));
  assert.deepEqual(apply({ lines: ["/tr"], line: 0, col: 3 }, { value: "tree", label: "tree" }, "/tr"), { lines: ["/tree "], line: 0, col: 6 });
  assert.equal(submitsOnEnter({ lines: ["/tr"], line: 0, col: 3 }, "/tr"), true);
  assert.equal(submitsOnEnter({ lines: ["see @sr"], line: 0, col: 7 }, "@sr"), false);
  assert.equal(from.asked.length, 0, "commands ask no hub for files");
});

test("plain words: nothing, unless Tab asks for the path being typed", async () => {
  const from = source(["notes/"]);
  assert.equal(await suggest({ lines: ["just no"], line: 0, col: 7 }, from, false), undefined);
  assert.deepEqual(from.asked, []);
  const forced = await suggest({ lines: ["just no"], line: 0, col: 7 }, from, true);
  assert.deepEqual([forced?.prefix, forced?.items[0]?.value], ["no", "notes/"]);
});

test("typing opens it at / starting the first line and @ starting a word; a command name is the first line's", () => {
  assert.equal(opens({ lines: ["/"], line: 0, col: 1 }), true);
  assert.equal(opens({ lines: ["see @"], line: 0, col: 5 }), true);
  assert.equal(opens({ lines: ["mail@x"], line: 0, col: 6 }), false);
  assert.equal(opens({ lines: ["a", "/x"], line: 1, col: 2 }), false);
  assert.equal(inCommandName({ lines: ["/model x"], line: 0, col: 8 }), false);
});
