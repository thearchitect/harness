// `harness banner` of a built bundle (HARNESS_BUNDLE; skipped without it): every font of its
// share/harness/fonts draws, a frame, the lists, a size and a font together refused.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

describe("harness banner", { skip }, () => {
  const root = bundle ?? "";
  const harness = join(root, "bin/harness");
  const fonts = join(root, "share/harness/fonts");

  test("every font draws; each has its licence beside it", async () => {
    const files = readdirSync(fonts);
    const names = [...files.filter((file) => file.endsWith(".flf")).map((file) => file.slice(0, -".flf".length)), ...files.filter((file) => file.endsWith(".tlf.license")).map((file) => file.slice(0, -".license".length))];
    assert.ok(names.includes("compact") && names.includes("ansiregular") && names.includes("mono9.tlf"), names.join(", "));
    for (const name of names) {
      assert.ok(existsSync(join(fonts, `${name}${name.endsWith(".tlf") ? "" : ".flf"}.license`)), `${name}: its licence`);
      const { stdout } = await run(harness, ["banner", "Ab", "--font", name]);
      assert.ok(stdout.split("\n").some((line) => line.trim() !== ""), `${name} draws`);
    }
    assert.equal((await run(harness, ["banner", "Planner"])).stdout.split("\n").length, 3 + 1, "small: 3 rows");
  });

  test("a frame, a comment prefix after it; the lists; a size and a font together refused", async () => {
    const framed = (await run(harness, ["banner", "Hi", "--box", "stone", "--comment", "// "])).stdout.split("\n");
    assert.match(framed[0] ?? "", /^\/\/ \+-+\+$/);
    assert.match((await run(harness, ["banner", "--fonts"])).stdout, /^compact \(small\) · 3 rows$/m);
    assert.match((await run(harness, ["banner", "--boxes"])).stdout, /^stone$/m);
    await assert.rejects(run(harness, ["banner", "x", "--size", "big", "--font", "bloody"]), (error: { stderr?: string }) => /a size and a font are not given together/.test(error.stderr ?? ""));
  });
});
