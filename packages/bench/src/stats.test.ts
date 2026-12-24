import assert from "node:assert/strict";
import { test } from "node:test";
import { benjaminiHochberg, bootstrap, detectable, kappa, mean, spearman, stratifiedDifference, stratifiedInterval, stratifiedPermutation } from "./stats.ts";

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

test("stratified: the mean of the cases' differences, not of the pooled cells; a case of other levels moves it not", () => {
  // A is 0.1 above B in each case; the cases lie far apart (0.9 and 0.3)
  const strata = [
    { a: [0.9, 0.92, 0.88], b: [0.8, 0.82, 0.78] },
    { a: [0.3, 0.32, 0.28], b: [0.2, 0.22, 0.18] },
  ];
  assert.ok(Math.abs(stratifiedDifference(strata) - 0.1) < 1e-9);
  // the cases' levels are no noise: permuted within each case, 0.1 stands out
  assert.ok(stratifiedPermutation(strata, 1) < 0.05);
  const [low, high] = stratifiedInterval(strata, 1);
  assert.ok(low <= 0.1 && 0.1 <= high && high - low < 0.1);
  // a case without one of the groups counts not
  assert.ok(Math.abs(stratifiedDifference([...strata, { a: [0.5], b: [] }]) - 0.1) < 1e-9);
  // the same groups: a large p
  assert.ok(stratifiedPermutation([{ a: [0.5, 0.6, 0.4], b: [0.5, 0.6, 0.4] }], 1) > 0.5);
});

test("detectable: 2.8 standard errors of the stratified difference; a wider spread or fewer cells, a larger one", () => {
  const narrow = [{ a: [0.5, 0.52, 0.48, 0.5], b: [0.4, 0.42, 0.38, 0.4] }];
  const wide = [{ a: [0.3, 0.7, 0.4, 0.6], b: [0.2, 0.6, 0.3, 0.5] }];
  // one stratum, n 4 each: sd a = sd b = s, SE = sqrt(2 s² / 4)
  const s = Math.sqrt((0.02 ** 2 * 2) / 3);
  assert.ok(Math.abs(detectable(narrow) - 2.8 * Math.sqrt((2 * s ** 2) / 4)) < 1e-9);
  assert.ok(detectable(wide) > detectable(narrow));
  assert.ok(detectable([{ a: [0.3, 0.7], b: [0.2, 0.6] }]) > detectable(wide));
});

test("Benjamini–Hochberg: each q its p times the tests over its rank, never above a larger p's", () => {
  const qs = benjaminiHochberg([0.01, 0.04, 0.03, 0.2]);
  assert.deepEqual(
    qs.map((q) => Number(q.toFixed(4))),
    [0.04, 0.0533, 0.0533, 0.2],
  );
});

test("Spearman: the same order 1, the reverse −1, ties by their mean rank", () => {
  assert.equal(
    spearman([
      [0.1, 10],
      [0.5, 20],
      [0.9, 35],
    ]),
    1,
  );
  assert.equal(
    spearman([
      [0.1, 3],
      [0.5, 2],
      [0.9, 1],
    ]),
    -1,
  );
  assert.ok(
    Math.abs(
      spearman([
        [1, 1],
        [1, 2],
        [2, 3],
      ]) - Math.sqrt(3) / 2,
    ) < 1e-9,
  );
});
