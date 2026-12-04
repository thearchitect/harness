import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HarnessError } from "#protocol/errors.ts";
import { layoutOf } from "#protocol/layout.ts";
import { ClientStates } from "./client-states.ts";

test("a web client's store: its own files, a stale revision refused, kept on rename, gone on revoke", () => {
  const home = mkdtempSync(join(tmpdir(), "client-states-"));
  const states = new ClientStates(home, () => assert.fail("no document problem expected"));
  const empty = states.read("phone", "settings");
  assert.equal(empty.value, undefined);

  const { revision } = states.write("phone", "settings", { "ui.theme": "light" }, empty.revision);
  assert.deepEqual(states.read("phone", "settings"), { value: { "ui.theme": "light" }, revision });
  assert.equal(states.read("laptop", "settings").value, undefined, "another client's store is its own");
  assert.throws(
    () => states.write("phone", "settings", { "ui.theme": "dark" }, empty.revision),
    (error: unknown) => error instanceof HarnessError && error.code === "conflict",
  );

  states.rename("phone", "pixel");
  assert.deepEqual(states.read("pixel", "settings").value, { "ui.theme": "light" });
  states.remove("pixel");
  assert.ok(!existsSync(join(layoutOf(home).clients, "pixel")));
});
