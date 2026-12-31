// harness doctor: a whole home has no errors; a broken document is an error that --fix restores from
// its last good copy; a session's cut line, an orphan entry and harness's entry of a newer format are
// told; a lock of a process that is gone is removed by --fix; harness's signing (macOS): its modes
// told and set by --fix, a keychain that does not open with its password, one file without the other.
// The store of secrets: its key, a plaintext copy, said and fixed.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encode } from "#protocol/documents/document.ts";
import { WORKSPACE } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { SecretsStore } from "#store/secrets.ts";
import { writeSshKey } from "#testkit/stand/stand.ts";
import { checkSigning, doctor, secretsFindings } from "./doctor.ts";

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "doctor-"));
  const layout = layoutOf(dir);
  for (const sub of [layout.hub, layout.agent, layout.sessions, layout.locks, layout.client]) {
    mkdirSync(sub, { recursive: true });
  }
  return dir;
}

test("a whole home: no errors", () => {
  const dir = home();
  writeFileSync(layoutOf(dir).workspace, JSON.stringify(encode(WORKSPACE, { revision: 1, entries: [] })));
  assert.deepEqual(
    doctor(dir, undefined, false).filter((finding) => finding.level !== "ok"),
    [],
  );
});

test("a broken document: an error; --fix restores its last good copy", () => {
  const dir = home();
  const path = layoutOf(dir).workspace;
  writeFileSync(`${path}.bak`, JSON.stringify(encode(WORKSPACE, { revision: 3, entries: [] })));
  writeFileSync(path, `{"version":${WORKSPACE.version},"rev`);
  assert.ok(doctor(dir, undefined, false).some((finding) => finding.path === path && finding.level === "error"));
  const fixed = doctor(dir, undefined, true).find((finding) => finding.path === path);
  assert.equal(fixed?.fixed, "its last good copy restored");
  assert.equal((JSON.parse(readFileSync(path, "utf8")) as { revision: number }).revision, 3);
});

test("a session: a broken line, an entry without its parent, harness's entry of a newer format", () => {
  const dir = home();
  const path = join(layoutOf(dir).sessions, "s.jsonl");
  writeFileSync(
    path,
    [
      JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "t", cwd: "/" }),
      JSON.stringify({ type: "message", id: "a", parentId: null }),
      "{ broken",
      JSON.stringify({ type: "message", id: "b", parentId: "nowhere" }),
      JSON.stringify({ type: "custom", id: "c", parentId: "a", customType: "harness-mode", data: { v: 9, mode: "plan" } }),
      "",
    ].join("\n"),
  );
  const found = doctor(dir, undefined, false).filter((finding) => finding.path === path);
  assert.ok(found.some((finding) => finding.what.startsWith("line 3 is cut short or broken") && finding.level === "error"));
  assert.ok(found.some((finding) => finding.what.includes("its parent nowhere")));
  assert.ok(found.some((finding) => finding.what.includes("harness-mode: format 9") && finding.level === "warning"));
});

test("a lock of a process that is gone: --fix removes it", () => {
  const dir = home();
  const lock = join(layoutOf(dir).locks, "s.lock");
  writeFileSync(lock, "999999");
  assert.ok(doctor(dir, undefined, false).some((finding) => finding.path === lock && finding.fixed === undefined));
  assert.equal(doctor(dir, undefined, true).find((finding) => finding.path === lock)?.fixed, "removed");
  assert.ok(!existsSync(lock));
});

test("harness's signing on another system than macOS: nothing told, whatever is in macos/", () => {
  const dir = home();
  const layout = layoutOf(dir);
  mkdirSync(layout.macos, { mode: 0o755 });
  chmodSync(layout.macos, 0o755);
  writeFileSync(layout.signingKeychain, "not a keychain", { mode: 0o644 });
  writeFileSync(layout.signingPassword, "password\n", { mode: 0o644 });
  assert.deepEqual(checkSigning(dir, true, "linux"), []);
  assert.equal(statSync(layout.macos).mode & 0o777, 0o755, "nothing changed");
  if (process.platform !== "darwin") {
    assert.ok(
      doctor(dir, undefined, false).every((finding) => !finding.path.startsWith(layout.macos)),
      "the doctor of this system tells nothing of it",
    );
  } else {
    // this system's doctor checks it: the test below
  }
});

test("harness's signing: none made, nothing told; modes told and set by --fix; a keychain that does not open, and one file without the other, are errors", { skip: process.platform !== "darwin" ? "macOS only: harness signs nothing elsewhere" : false }, () => {
  const dir = home();
  const layout = layoutOf(dir);
  assert.deepEqual(checkSigning(dir, false), []);

  mkdirSync(layout.macos, { mode: 0o755 });
  chmodSync(layout.macos, 0o755);
  writeFileSync(layout.signingPassword, "password\n", { mode: 0o644 });
  chmodSync(layout.signingPassword, 0o644);
  const told = checkSigning(dir, false);
  assert.ok(told.some((finding) => finding.path === layout.macos && finding.level === "error" && /mode 755, not 700/.test(finding.what)));
  assert.ok(told.some((finding) => finding.path === layout.signingPassword && /mode 644, not 600/.test(finding.what)));
  assert.ok(told.some((finding) => finding.path === layout.macos && /one without the other/.test(finding.what)));
  checkSigning(dir, true);
  assert.equal(statSync(layout.macos).mode & 0o777, 0o700);
  assert.equal(statSync(layout.signingPassword).mode & 0o777, 0o600);

  // a keychain that is none (or one its password does not open)
  writeFileSync(layout.signingKeychain, "not a keychain", { mode: 0o600 });
  assert.ok(checkSigning(dir, false).some((finding) => finding.path === layout.signingKeychain && finding.level === "error" && /does not open/.test(finding.what)));
});

test("the store of secrets: no store, no key, a plaintext copy, a file outside the sections; --fix makes it ready and removes the copy", () => {
  const dir = home();
  const userHome = join(dir, "user");
  mkdirSync(userHome, { recursive: true });
  const store = new SecretsStore({ root: dir, env: { ...process.env, HOME: userHome, CAGE_SSH_IDENTITY: "" } });
  const cage = join(dir, ".cage");
  const at = (fix: boolean): string[] => secretsFindings(store, true, fix).map((finding) => `${finding.level} ${finding.what}${finding.fixed !== undefined ? ` — ${finding.fixed}` : ""}`);

  assert.deepEqual(at(false), ["warning no store of secrets yet (the hub makes it at its start; --fix makes it now)", "info the store of secrets can live in your own git: secrets.root in the hub's configuration (docs/operations/install.md)"]);
  assert.match(at(true)[0] ?? "", /^warning the store of secrets has no key of this machine: no id_\* key in ~\/\.ssh/);
  assert.ok(existsSync(join(cage, "cage.yaml")), "made");

  writeSshKey(userHome);
  assert.match(at(true)[0] ?? "", /^ok the store of secrets: this machine's key among its recipients — this machine's key added \(ssh-ed25519 /);
  store.set("user:token.env", "TOKEN", "the-token");
  mkdirSync(join(cage, "user"), { recursive: true });
  writeFileSync(join(cage, "user", "token.env"), "TOKEN=the-token\n");
  assert.ok(at(false).includes("warning a plaintext copy of a secret (cage reads the store); --fix removes it"), at(false).join("\n"));
  assert.ok(at(true).includes("warning a plaintext copy of a secret (cage reads the store) — removed"));
  assert.ok(!existsSync(join(cage, "user", "token.env")));
  assert.deepEqual(at(false), ["ok the store of secrets: this machine's key among its recipients", "info the store of secrets can live in your own git: secrets.root in the hub's configuration (docs/operations/install.md)"]);
});
