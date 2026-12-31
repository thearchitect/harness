// pi's files: pi's SettingsManager on harness's storage writes atomically — a reader never sees half
// a file while another process writes; pi's broken file gets its last good copy back before pi reads
// it; a session of an earlier pi format is kept before pi rewrites it; the queue modes are always `all`.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { AtomicSettingsStorage, PiFilesGuard, piSettings } from "./pi-files.ts";
import { guardSessionFile } from "./session-files.ts";

test("pi's queue modes are `all` whatever its settings file says, after a reload too; the file is left as it is", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-"));
  const cwd = mkdtempSync(join(tmpdir(), "cwd-"));
  const file = JSON.stringify({ steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" });
  writeFileSync(join(agentDir, "settings.json"), file);
  const settings = piSettings(cwd, agentDir);
  assert.deepEqual([settings.getSteeringMode(), settings.getFollowUpMode()], ["all", "all"]);

  await settings.reload();
  assert.deepEqual([settings.getSteeringMode(), settings.getFollowUpMode()], ["all", "all"]);
  assert.equal(readFileSync(join(agentDir, "settings.json"), "utf8"), file);
});

test("pi's settings through harness's storage: another process reading all along never sees half a file", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-"));
  const cwd = mkdtempSync(join(tmpdir(), "cwd-"));
  const storage = new AtomicSettingsStorage(cwd, agentDir);
  const settings = SettingsManager.fromStorage(storage, { projectTrusted: true });
  settings.setEnabledModels(["a/b"]);
  await settings.flush();
  const path = join(agentDir, "settings.json");
  // a reader in another process: parses the file as fast as it can until told to stop
  const reader = spawn(process.execPath, ["-e", `const fs=require("node:fs");let torn=0,reads=0;const end=Date.now()+3000;while(Date.now()<end){try{JSON.parse(fs.readFileSync(${JSON.stringify(path)},"utf8"));reads++}catch{torn++}}process.stdout.write(JSON.stringify({torn,reads}))`]);
  let out = "";
  reader.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  for (let index = 0; index < 200; index += 1) {
    settings.setEnabledModels(Array.from({ length: 50 + (index % 50) }, (_, model) => `provider/model-${index}-${model}`));
    await settings.flush();
  }
  await new Promise((resolve) => reader.once("exit", resolve));
  const { torn, reads } = JSON.parse(out) as { torn: number; reads: number };
  assert.ok(reads > 0);
  assert.equal(torn, 0, "never half a file");
});

test("pi's file that does not parse: set aside, its last good copy back before pi reads it, told", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-"));
  const path = join(agentDir, "auth.json");
  const problems: DocumentProblem[] = [];
  const guard = new PiFilesGuard(agentDir, (problem) => problems.push(problem));
  writeFileSync(path, JSON.stringify({ anthropic: { type: "api_key", key: "k" } }));
  guard.guard();
  assert.equal(problems.length, 0);
  writeFileSync(path, '{"anthropic":{"type":"api');
  guard.guard();
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { anthropic: { type: "api_key", key: "k" } });
  assert.equal(problems.length, 1);
  assert.equal(problems[0]?.restored, "backup");
  assert.ok(problems[0]?.kept !== undefined && readFileSync(problems[0].kept, "utf8").startsWith('{"anthropic"'));

  guard.guard();
  assert.equal(problems.length, 1, "told once");
});

test("pi's files unchanged since their last guard are not locked, read or copied again; a changed one is", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-"));
  const path = join(agentDir, "settings.json");
  const backup = `${path}.bak`;
  const guard = new PiFilesGuard(agentDir, () => assert.fail("nothing to tell"));
  writeFileSync(path, JSON.stringify({ defaultModel: "a" }));
  guard.guard();
  const first = statSync(backup);

  guard.guard();
  const again = statSync(backup);
  assert.deepEqual([again.ino, again.mtimeMs], [first.ino, first.mtimeMs], "the copy is the one made before: nothing copied");
  assert.ok(!existsSync(`${path}.lock`));

  writeFileSync(path, JSON.stringify({ defaultModel: "a longer one" }));
  guard.guard();
  assert.notEqual(statSync(backup).ino, first.ino, "copied again");
  assert.equal(readFileSync(backup, "utf8"), readFileSync(path, "utf8"));
});

test("a good copy that is gone is made again though its file did not change", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-"));
  const path = join(agentDir, "models.json");
  const guard = new PiFilesGuard(agentDir, () => assert.fail("nothing to tell"));
  writeFileSync(path, JSON.stringify({ providers: {} }));
  guard.guard();
  rmSync(`${path}.bak`);

  guard.guard();
  assert.equal(readFileSync(`${path}.bak`, "utf8"), readFileSync(path, "utf8"));
});

test("pi's file broken at the first guard with no good copy: set aside, left as it is, told once until it changes", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-"));
  const path = join(agentDir, "auth.json");
  const problems: DocumentProblem[] = [];
  const guard = new PiFilesGuard(agentDir, (problem) => problems.push(problem));
  writeFileSync(path, '{"anthropic"');
  guard.guard();
  assert.equal(problems.length, 1);
  assert.equal(problems[0]?.restored, undefined);
  assert.equal(readFileSync(path, "utf8"), '{"anthropic"');
  assert.equal(readdirSync(agentDir).filter((name) => name.startsWith("auth.json.corrupt-")).length, 1);

  guard.guard();
  assert.equal(problems.length, 1, "the same broken file is not told again");
  assert.equal(readdirSync(agentDir).filter((name) => name.startsWith("auth.json.corrupt-")).length, 1);

  writeFileSync(path, '{"anthropic":{');
  guard.guard();
  assert.equal(problems.length, 2, "a new breakage is told");
});

test("a session of an earlier pi format is kept before pi rewrites it; pi's current one is not copied", () => {
  const dir = mkdtempSync(join(tmpdir(), "sess-"));
  const old = join(dir, "old.jsonl");
  writeFileSync(old, `${JSON.stringify({ type: "session", version: 2, id: "s", timestamp: "t", cwd: "/" })}\n`);
  guardSessionFile(old, () => assert.fail("nothing to tell"));
  assert.ok(existsSync(`${old}.v2.bak`));
  const current = join(dir, "current.jsonl");
  writeFileSync(current, `${JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "t", cwd: "/" })}\n`);
  guardSessionFile(current, () => assert.fail("nothing to tell"));
  assert.ok(!existsSync(`${current}.v3.bak`));
});
