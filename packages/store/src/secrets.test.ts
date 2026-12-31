// The store of secrets on the bundle's cage: made with harness's cage.yaml, this machine's key added
// (the operator's recipients kept), the reason when cage finds none; a value kept without its
// plaintext copy, read, listed by name only, run with (its output masked or as it is), removed; a new
// machine's key taken by a reencrypt.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeSshKey } from "#testkit/stand/stand.ts";
import { CageRoot, HARNESS_OWN_REFUSAL, SecretsError, SecretsStore } from "./secrets.ts";

/** A user of the machine: its home, and cage's environment there (no key of the machine's own user). */
function user(name: string, root: string): { home: string; store: SecretsStore } {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  return { home, store: new SecretsStore({ root: join(root, "store"), env: { ...process.env, HOME: home, CAGE_SSH_IDENTITY: "" } }) };
}

function place(): string {
  return mkdtempSync(join(tmpdir(), "secrets-"));
}

test("without a key: the store made, harness's cage.yaml, no recipient, and why", () => {
  const root = place();
  const { home, store } = user("alice", root);
  const none = store.initialize();
  assert.deepEqual(none, { root: join(root, "store"), state: "no-key", reason: "no id_* key in ~/.ssh" });
  const yaml = readFileSync(join(root, "store", ".cage", "cage.yaml"), "utf8");
  for (const line of ["default: .cage/secrets", "harness: .cage/harness", "mcp: .cage/mcp", "user: .cage/user", "owner: []"]) {
    assert.ok(yaml.includes(line), `${line} in\n${yaml}`);
  }
  assert.match(yaml, /envs:\n {2}harness:\n {4}recipients: \[ owner \]\n {4}files: \[\]/);

  // a key with a passphrase only: cage skips it
  mkdirSync(join(home, ".ssh"), { recursive: true });
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(join(home, ".ssh", "id_ed25519"), privateKey.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: "pass" }), { mode: 0o600 });
  assert.equal(store.initialize().reason, "every id_* key of ~/.ssh has a passphrase");
  const named = new SecretsStore({ root: join(root, "store"), env: { ...process.env, HOME: home, CAGE_SSH_IDENTITY: join(home, "gone") } });
  assert.equal(named.initialize().reason, `CAGE_SSH_IDENTITY ${join(home, "gone")} is missing or has a passphrase`);
  assert.throws(() => store.set("user:token.env", "TOKEN", "v"), SecretsError);
});

test("a key: added to owner once, the operator's recipients and comments kept", () => {
  const root = place();
  const { home, store } = user("alice", root);
  mkdirSync(join(root, "store", ".cage"), { recursive: true });
  const other = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGhnF9CJAEEwW4mZfjOPwevXbDNlLKHAAg8k3GN3M0wv";
  writeFileSync(join(root, "store", ".cage", "cage.yaml"), `kind: cage/v1\n# the laptop's key, added by hand\nrecipients:\n  owner: ["${other}"]\n`);
  writeSshKey(home);
  const first = store.initialize();
  assert.equal(first.state, "ready");
  assert.match(first.added ?? "", /^ssh-ed25519 \S+$/);
  const yaml = readFileSync(join(root, "store", ".cage", "cage.yaml"), "utf8");
  assert.ok(yaml.includes("# the laptop's key, added by hand"), yaml);
  assert.ok(yaml.includes(other) && yaml.includes(first.added ?? "?"), yaml);
  const again = store.initialize();
  assert.deepEqual(again, { root: join(root, "store"), state: "ready" });
  assert.equal(readFileSync(join(root, "store", ".cage", "cage.yaml"), "utf8"), yaml, "nothing written again");
});

test("a value kept without its plaintext copy, read, listed by name, removed", () => {
  const root = place();
  const { home, store } = user("alice", root);
  writeSshKey(home);
  store.set("harness:proxy.env", "HARNESS_PROVIDER_PROXY", "socks5://user:the-password@proxy.example:1080");
  store.set("user:token.env", "TOKEN", "the-token");
  store.set("user:token.env", "OTHER", "the-other");
  assert.ok(!existsSync(join(root, "store", ".cage", "harness", "proxy.env")), "no plaintext copy");
  assert.deepEqual(store.plaintext(), []);
  assert.equal(store.get("harness:proxy.env", "HARNESS_PROVIDER_PROXY"), "socks5://user:the-password@proxy.example:1080");
  assert.equal(store.get("user:token.env", "TOKEN"), "the-token", "a later variable kept the earlier");
  assert.equal(store.get("user:token.env", "MISSING"), undefined);
  const listed = store.list();
  assert.deepEqual(listed, [
    { ref: "harness:proxy.env", variables: ["HARNESS_PROVIDER_PROXY"] },
    { ref: "user:token.env", variables: ["TOKEN", "OTHER"] },
  ]);
  assert.ok(!JSON.stringify(listed).includes("the-"), "no value");
  assert.throws(() => store.set("token.env", "TOKEN", "v"), /project's cage/);

  // a command with the variables: its output masked, or as it is (a stream another program reads)
  const ran = (mask: boolean): string => {
    const [cage, ...args] = store.runArgs(["user:token.env"], ["sh", "-c", 'printf "%s" "$TOKEN"'], { mask });
    return spawnSync(cage ?? "cage", args, { env: { ...process.env, HOME: home, CAGE_SSH_IDENTITY: "" }, encoding: "utf8" }).stdout;
  };
  assert.ok(!ran(true).includes("the-token"), "masked");
  assert.equal(ran(false), "the-token", "as it is");

  store.remove("harness:proxy.env");
  assert.deepEqual(store.list().map((file) => file.ref), ["user:token.env"]);
  assert.ok(!readFileSync(join(root, "store", ".cage", "cage.yaml"), "utf8").includes("harness:proxy.env"));
});

test("keep: the sections' boundary, harness's own refused when the caller says so; a cage's value read by a file or an env, its envs told", () => {
  const root = place();
  const { home, store } = user("alice", root);
  writeSshKey(home);
  const keep = (ref: string, variable: string, harnessOwn: boolean): void => store.keep(ref, variable, "the-value", { mcpServers: ["github"], harnessOwn });
  assert.throws(() => keep("token.env", "TOKEN", true), /project's cage/);
  assert.throws(() => keep("mcp:gitlab.env", "TOKEN", true), /no server gitlab/);
  assert.throws(() => keep("harness:mine.env", "TOKEN", true), /not a secret of harness's own/);
  assert.throws(() => keep("harness:proxy.env", "HARNESS_PROVIDER_PROXY", false), new RegExp(HARNESS_OWN_REFUSAL));
  keep("harness:proxy.env", "HARNESS_PROVIDER_PROXY", true);
  keep("mcp:github.env", "GITHUB_TOKEN", false);
  assert.equal(store.get("mcp:github.env", "GITHUB_TOKEN"), "the-value");
  assert.deepEqual(store.plaintext(), []);

  const cage = new CageRoot({ root: join(root, "store"), env: { ...process.env, HOME: home, CAGE_SSH_IDENTITY: "" } });
  assert.equal(cage.value("mcp:github.env", "GITHUB_TOKEN"), "the-value");
  assert.equal(cage.value("@mcp", "GITHUB_TOKEN"), "the-value");
  assert.equal(cage.value("mcp:github.env", "MISSING"), undefined);
  assert.deepEqual(cage.envsOf("mcp:github.env"), ["mcp"]);
  assert.deepEqual(cage.envsOf("user:none.env"), []);
});

test("a new machine: its key added, it reads after a machine that reads runs reencrypt", () => {
  const root = place();
  const laptop = user("laptop", root);
  writeSshKey(laptop.home);
  laptop.store.set("user:token.env", "TOKEN", "the-token");

  const workstation = user("workstation", root);
  writeSshKey(workstation.home);
  assert.equal(workstation.store.initialize().state, "ready", "its key among the recipients");
  assert.deepEqual(workstation.store.list(), [{ ref: "user:token.env", unreadable: true }]);
  assert.equal(workstation.store.files()[0]?.readable, false);

  const done = laptop.store.reencrypt();
  assert.deepEqual(done, { encrypted: 1, unreadable: [], recipients: 2 });
  assert.deepEqual(laptop.store.plaintext(), [], "the plaintext copies removed");
  assert.equal(workstation.store.get("user:token.env", "TOKEN"), "the-token");
});
