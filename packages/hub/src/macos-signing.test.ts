// signApp and the user's keychains' search list, through a fake system: harness's keychain joins
// the list only when codesign finds no identity off it, and leaves it after, whatever the signing
// came to, every other entry kept in its order; opening the signing takes off one a signing cut
// short left there.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureSigning, signApp, type Signing, type SystemRun } from "./macos-signing.ts";

const LOGIN = "/Users/someone/Library/Keychains/login.keychain-db";
const OURS = "/Users/someone/.harness/macos/signing.keychain-db";
const OTHER = "/Users/someone/other.keychain-db";
const SIGNING: Signing = { keychain: OURS, certificate: "A".repeat(40) };
const APP = "/Users/someone/Applications/.staging-Harness.app";

type Call = { command: string; args: string[] };

/**
 * `security list-keychains` over a list of its own, `codesign` answering by `sign` (the list as it
 * is when it signs); every call recorded by its command's name.
 */
function fakeSystem(sign: (list: string[], path: string) => { code: number; stderr: string }): { run: SystemRun; ran: Call[]; list: string[] } {
  const fake = { ran: [] as Call[], list: [LOGIN], run: undefined as unknown as SystemRun };
  fake.run = async (command, args) => {
    const name = command.split("/").pop() ?? command;
    fake.ran.push({ command: name, args });
    if (name === "security" && args[0] === "list-keychains" && args.includes("-s")) {
      fake.list = args.slice(args.indexOf("-s") + 1);
      return { code: 0, stdout: "", stderr: "" };
    } else if (name === "security" && args[0] === "list-keychains") {
      return { code: 0, stdout: fake.list.map((path) => `    "${path}"\n`).join(""), stderr: "" };
    } else if (name === "codesign") {
      return { stdout: "", ...sign(fake.list, args.at(-1) ?? "") };
    } else {
      return { code: 1, stdout: "", stderr: `not faked: ${command}` };
    }
  };
  return fake;
}

/** What codesign says on macOS 26 off the list. */
const NO_IDENTITY = { code: 1, stderr: `${SIGNING.certificate}: no identity found\n` };
const SIGNED = { code: 0, stderr: "" };

/** The calls as words: `list`, `set <entries>`, `codesign <path's last part>`. */
function calls(ran: Call[]): string[] {
  return ran.map((call) => {
    if (call.command === "security" && call.args.includes("-s")) {
      return `set ${call.args.slice(call.args.indexOf("-s") + 1).join(" ")}`;
    } else if (call.command === "security") {
      return "list";
    } else {
      return `${call.command} ${call.args.at(-1)?.split("/").pop()}`;
    }
  });
}

test("signApp: codesign that finds the identity off the search list signs with the list untouched", async () => {
  const fake = fakeSystem(() => SIGNED);
  await signApp(fake.run, SIGNING, APP, "io.test.app");
  assert.deepEqual(calls(fake.ran), ["codesign kitty", "codesign .staging-Harness.app"]);
  assert.deepEqual(fake.list, [LOGIN]);
});

test("signApp: no identity found off the list — ours joins it at its end, codesign again, ours leaves it, the rest kept in its order", async () => {
  const fake = fakeSystem((list, path) => {
    if (!list.includes(OURS)) {
      return NO_IDENTITY;
    } else if (path.endsWith("/kitty")) {
      // another program changes the list meanwhile
      fake.list = [OTHER, ...list];
      return SIGNED;
    } else {
      return SIGNED;
    }
  });
  await signApp(fake.run, SIGNING, APP, "io.test.app");
  assert.deepEqual(calls(fake.ran), ["codesign kitty", "list", `set ${LOGIN} ${OURS}`, "codesign kitty", "codesign .staging-Harness.app", "list", `set ${OTHER} ${LOGIN}`]);
  assert.deepEqual(fake.list, [OTHER, LOGIN], "only ours taken off");
});

test("signApp: a signing that fails with ours in the list still takes it off, and throws codesign's failure", async () => {
  const fake = fakeSystem((list, path) => (!list.includes(OURS) ? NO_IDENTITY : path.endsWith("/kitty") ? SIGNED : { code: 1, stderr: "the bundle: resource fork not allowed\n" }));
  await assert.rejects(signApp(fake.run, SIGNING, APP, "io.test.app"), /^Error: signing Harness\.app: the bundle: resource fork not allowed$/);
  assert.deepEqual(calls(fake.ran).slice(-2), ["list", `set ${LOGIN}`]);
  assert.deepEqual(fake.list, [LOGIN]);
});

test("signApp: no identity found in the list either — taken off, and told", async () => {
  const fake = fakeSystem(() => NO_IDENTITY);
  await assert.rejects(signApp(fake.run, SIGNING, APP, "io.test.app"), new RegExp(`finds no identity ${SIGNING.certificate}, also with ${OURS} in the search list`));
  assert.deepEqual(calls(fake.ran), ["codesign kitty", "list", `set ${LOGIN} ${OURS}`, "codesign kitty", "list", `set ${LOGIN}`]);
  assert.deepEqual(fake.list, [LOGIN]);
});

test("signApp: another failure off the list is thrown at once, the list untouched", async () => {
  const fake = fakeSystem(() => ({ code: 1, stderr: "kitty: No such file or directory\n" }));
  await assert.rejects(signApp(fake.run, SIGNING, APP, "io.test.app"), /^Error: signing Harness\.app's kitty: kitty: No such file or directory$/);
  assert.deepEqual(calls(fake.ran), ["codesign kitty"]);
  assert.deepEqual(fake.list, [LOGIN]);
});

test("ensureSigning: opening the signing takes off the list a keychain a signing cut short left there, the rest kept", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-signing-"));
  const place = { dir, keychain: join(dir, "signing.keychain-db"), password: join(dir, "signing.password") };
  writeFileSync(place.keychain, "");
  writeFileSync(place.password, "secret\n");
  const fake = fakeSystem(() => SIGNED);
  fake.list = [LOGIN, place.keychain, OTHER];
  const system: SystemRun = async (command, args, input) => {
    if (command.endsWith("/security") && args[0] === "-i") {
      return { code: 0, stdout: "", stderr: "" };
    } else if (command.endsWith("/security") && args[0] === "find-certificate") {
      return { code: 0, stdout: `SHA-1 hash: ${SIGNING.certificate}\n`, stderr: "" };
    } else {
      return await fake.run(command, args, input);
    }
  };
  const opened = await ensureSigning(place, system, undefined, () => "secret\n");
  assert.equal(opened.outcome, "current");
  assert.deepEqual(fake.list, [LOGIN, OTHER]);
});
