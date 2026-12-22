import assert from "node:assert/strict";
import { test } from "node:test";
import { bootstrap, kappa, mean, permutation } from "./stats.ts";

test("κ: full agreement 1, agreement by chance alone about 0", () => {
  assert.equal(
    kappa([
      [0, 0],
      [1, 1],
      [2, 2],
    ]),
    1,
  );
  const chance = kappa([
    [0, 0],
    [0, 2],
    [2, 0],
    [2, 2],
  ]);
  assert.equal(chance, 0);
});

test("the bootstrap interval holds the mean, the same for the same seed", () => {
  const values = [0.2, 0.4, 0.5, 0.6, 0.8];
  const [low, high] = bootstrap(values, 3);
  assert.ok(low <= mean(values) && mean(values) <= high);
  assert.deepEqual(bootstrap(values, 3), [low, high]);
});

test("permutation: groups far apart give a small p, the same group a large one", () => {
  assert.ok(permutation([0.9, 0.85, 0.95, 0.9, 0.88], [0.1, 0.15, 0.2, 0.12, 0.1], 1) < 0.05);
  assert.ok(permutation([0.5, 0.6, 0.4], [0.5, 0.6, 0.4], 1) > 0.5);
});
