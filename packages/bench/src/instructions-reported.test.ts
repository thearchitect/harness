// The long run before a push (HARNESS_BUNDLE: nix/check.nix sets it; skipped without it): the current
// instruction sets are the latest report's (packages/extension/src/instructions/changes/). A push that
// changes their texts carries their report, its own commit, the last before the long run
// (`harness-bench instructions report --slug <slug>`), so every change of what the model is told is
// a diff to read. Not a check of each commit: the report comes once, for the push.

import assert from "node:assert/strict";
import { test } from "node:test";
import { unreported } from "./instructions-report.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it): the long run's check" : false;

test("the current instruction sets are the latest report's", { skip }, () => {
  assert.equal(unreported(), undefined);
});
