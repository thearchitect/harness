import assert from "node:assert/strict";
import { test } from "node:test";
import { cells } from "./matrix.ts";

const SPEC = { cases: ["browser", "update"], models: ["anthropic/claude-opus-5-5:medium", "anthropic/claude-opus-5-6:medium"], sets: ["a", "b", "c"], languages: ["en", "ru"], repeats: 5, seed: 7 };

test("every case × model × set × language × repeat once, each named so its directory says what it is", () => {
  const all = cells(SPEC);
  assert.equal(all.length, 2 * 2 * 3 * 2 * 5);
  assert.equal(new Set(all.map((cell) => cell.id)).size, all.length);
  assert.ok(all.some((cell) => cell.id === "browser--anthropic_claude-opus-5-5_medium--b--ru--r3" && cell.language === "ru"));
});

test("the seed decides the order: the same seed the same order, another seed another", () => {
  const ids = (seed: number): string[] => cells({ ...SPEC, seed }).map((cell) => cell.id);
  assert.deepEqual(ids(7), ids(7));
  assert.notDeepEqual(ids(7), ids(8));
  // shuffled: not the order the loops make
  assert.notDeepEqual(
    ids(7),
    [...ids(7)].sort((a, b) => a.localeCompare(b)),
  );
});

test("repeats is a whole number from 1", () => {
  assert.throws(() => cells({ ...SPEC, repeats: 0 }), /repeats/);
});
