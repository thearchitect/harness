import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cellMetrics, citationsOf, formOf, questionsOf } from "./metrics.ts";

/** A repository with one file and one function in it. */
function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "bench-metrics-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "order.ts"), "export function placeOrder() {}\n");
  execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", ["-C", dir, "add", "."]);
  return dir;
}

test("the form: shares of bullets, nested bullets and prose; code spans per 100 words", () => {
  const form = formOf("One two three four.\n\n- five six\n  - seven eight\n\n`a` `b`");
  assert.equal(form.words, 10);
  assert.equal(Math.round(form.bullets), 40);
  assert.equal(Math.round(form.nested), 20);
  assert.equal(form.symbols, 2);
});

test("citations: a path that exists and one that does not; an identifier git grep finds and one it does not; other spans not counted", () => {
  const dir = repository();
  const cited = citationsOf("`src/order.ts:12` `src/gone.ts` `placeOrder()` `cancelOrder()` `npm test`", dir);
  assert.deepEqual(
    { paths: cited.paths, pathsFound: cited.pathsFound, identifiers: cited.identifiers, identifiersFound: cited.identifiersFound },
    { paths: 2, pathsFound: 1, identifiers: 2, identifiersFound: 1 },
  );
  assert.deepEqual(cited.missing.sort(), ["cancelOrder()", "src/gone.ts"]);
});

test("questions: sentences ending with a question mark, none counted inside code", () => {
  assert.equal(questionsOf("Shall I go on? Which one: A or B?\n`a?b` ```\nx?\n```"), 2);
});

test("a session: tokens summed, tools counted, files read once each, each turn's last answer, the plan is the last", () => {
  const dir = repository();
  const file = join(dir, "session.jsonl");
  const entry = (message: unknown): string => JSON.stringify({ type: "message", message });
  writeFileSync(
    file,
    [
      JSON.stringify({ type: "session" }),
      entry({ role: "user", content: "first" }),
      entry({ role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "src/order.ts" } }], usage: { input: 10, output: 5, cost: { total: 0.5 } } }),
      entry({ role: "toolResult", content: "…" }),
      entry({ role: "assistant", content: [{ type: "text", text: "An answer." }], usage: { input: 20, output: 7 } }),
      entry({ role: "user", content: "second" }),
      entry({ role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "src/order.ts" } }, { type: "text", text: "- Change `placeOrder()` in `src/order.ts`. Go on?" }], usage: { input: 30, output: 9 } }),
    ].join("\n"),
  );
  const metrics = cellMetrics(file, dir);
  assert.equal(metrics.turns, 2);
  assert.deepEqual(metrics.tokens, { input: 60, output: 21, cacheRead: 0, cacheWrite: 0, cost: 0.5 });
  assert.deepEqual(metrics.tools, { read: 2 });
  assert.equal(metrics.filesRead, 1);
  assert.equal(metrics.answers.length, 2);
  assert.equal(metrics.plan.citations.pathsFound, 1);
  assert.equal(metrics.plan.citations.identifiersFound, 1);
  assert.equal(metrics.plan.questions, 1);
});
