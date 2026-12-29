// The store's references: its sections, harness's own contract, a project's secret refused; cage's
// command line that runs a command with them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cageRunCommand, HARNESS_SECRETS, harnessSecretOf, harnessSecretRef, parseSecretRef, secretRefProblem } from "./secrets.ts";

test("harness's own references: plain, and a machine's own", () => {
  assert.equal(harnessSecretRef(HARNESS_SECRETS.proxy), "harness:proxy.env");
  assert.equal(harnessSecretRef(HARNESS_SECRETS.telegram, "alice@laptop"), "harness:telegram.alice@laptop.env");
  assert.throws(() => harnessSecretRef(HARNESS_SECRETS.telegram), /each machine has its own/);
  assert.deepEqual(harnessSecretOf("telegram.alice@laptop"), { secret: HARNESS_SECRETS.telegram, machine: "alice@laptop" });
  assert.deepEqual(harnessSecretOf("telegram-app"), { secret: HARNESS_SECRETS.telegramApp });
  assert.equal(harnessSecretOf("telegram"), undefined);
});

test("the sections' boundary: harness:'s contract, mcp: a global server, user: any name, anything else a project's", () => {
  assert.deepEqual(parseSecretRef("user:token.env"), { section: "user", name: "token", file: "token.env" });
  assert.match(secretRefProblem("token.env", "T", []) ?? "", /a project's secret goes to the project's cage/);
  assert.match(secretRefProblem("ops:db.env", "T", []) ?? "", /a project's secret goes to the project's cage/);
  assert.match(secretRefProblem("user:key", "T", []) ?? "", /\.env files/);
  assert.equal(secretRefProblem("harness:proxy.env", "HARNESS_PROVIDER_PROXY", []), undefined);
  assert.match(secretRefProblem("harness:proxy.env", "OTHER", []) ?? "", /holds HARNESS_PROVIDER_PROXY, not OTHER/);
  assert.match(secretRefProblem("harness:mine.env", "T", []) ?? "", /not a secret of harness's own \(harness:proxy\.env, harness:telegram-app\.env, harness:telegram\.<machine>\.env\)/);
  assert.equal(secretRefProblem("mcp:github.env", "GITHUB_TOKEN", ["github"]), undefined);
  assert.match(secretRefProblem("mcp:github.env", "GITHUB_TOKEN", []) ?? "", /no server github in ~\/\.harness\/agent\/mcp\.json/);
  assert.equal(secretRefProblem("user:anything.env", "ANY_NAME", []), undefined);
  assert.match(secretRefProblem("user:anything.env", "1BAD", []) ?? "", /not a variable's name/);
});

test("cage's command line: the store's root, the references, the command; its output masked or as it is; a reference of no section refused", () => {
  assert.deepEqual(cageRunCommand("/bin/cage", "/store", ["user:a.env", "harness:telegram.alice@laptop.env"], ["server", "--flag"], { mask: true }), [
    "/bin/cage",
    "-wd",
    "/store",
    "run",
    "user:a.env",
    "harness:telegram.alice@laptop.env",
    "-",
    "server",
    "--flag",
  ]);
  assert.deepEqual(cageRunCommand("/bin/cage", "/store", ["user:a.env"], ["server"], { mask: false }), ["/bin/cage", "-wd", "/store", "run", "-no-mask", "user:a.env", "-", "server"]);
  assert.throws(() => cageRunCommand("/bin/cage", "/store", ["ops:db.env"], ["server"], { mask: true }), /a project's secret goes to the project's cage/);
});
