// harness_secrets: a secret loaded into the session from harness's store, a cage (a file's reference,
// an `@env`), a file (whole, a `.env` variable) or a command's stdout — never in a log or an answer;
// saved to harness's store within its boundary or to a project's cage; told about without its value.
// Loading and saving are refused in PLAN; a name the session has not is refused. The real cage of
// the development shell, with a key of a temporary home.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CageRoot, SecretsStore } from "#store/secrets.ts";
import type { RunMode } from "#protocol/state.ts";
import { SECRETS_ROOT_ENV } from "#protocol/secrets.ts";
import { writeSshKey } from "#testkit/stand/stand.ts";
import { registerSecretTools, SECRETS_PLAN_REFUSAL, unknownSecret } from "./secret-tools.ts";
import { sessionSecrets } from "./secrets.ts";
import { Logger } from "#protocol/log.ts";
import { commandOutputPath, CommandOutputReader } from "#store/command-output.ts";
import { OutputStores } from "../tasks/output-stores.ts";

const dir = mkdtempSync(join(tmpdir(), "secret-tools-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// cage finds the user's key in this home; harness's store is where the hub would say
const home = join(dir, "home");
writeSshKey(home);
process.env.HOME = home;
process.env.CAGE_SSH_IDENTITY = "";
const storeRoot = join(dir, "store");
process.env[SECRETS_ROOT_ENV] = storeRoot;
const store = new SecretsStore({ root: storeRoot, env: process.env });
assert.equal(store.initialize().state, "ready");
const agentDir = join(dir, "agent");
mkdirSync(agentDir, { recursive: true });
writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { github: { command: "github-mcp" } } }));
const project = join(dir, "project");
mkdirSync(project, { recursive: true });

/** A project's cage at `root`: this home's key its recipient, `files` in its env `dev`. */
function projectCage(root: string, files: string[]): CageRoot {
  mkdirSync(root, { recursive: true });
  const cage = new CageRoot({ root, env: process.env });
  cage.must(["init"]);
  const key = (JSON.parse(cage.must(["whoami", "-json"])) as { keys: string[] }).keys[0] ?? "";
  writeFileSync(
    join(root, ".cage", "cage.yaml"),
    ["kind: cage/v1", "dirs:", "  default: .cage/secrets", "recipients:", `  me: ["${key}"]`, "envs:", "  dev:", "    recipients: [me]", `    files: [${files.join(", ")}]`, ""].join("\n"),
  );
  return cage;
}

type Result = { content: { type: string; text: string }[]; structuredContent: Record<string, unknown> };
type Tool = { name: string; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<Result> };
type Handler = (event: { toolCallId: string }) => void;

/** The three tools as registered, in a session of their own, the run's mode as `mode` says. */
function secretTools(sessionId: string): {
  mode: { now: RunMode };
  told: string[];
  call(tool: string, params: Record<string, unknown>, toolCallId?: string): Promise<Result>;
  end(toolCallId: string): void;
} {
  const tools = new Map<string, Tool>();
  const handlers = new Map<string, Handler[]>();
  const pi = {
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    on: (event: string, handler: Handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
  } as unknown as ExtensionAPI;
  const mode = { now: "build" as RunMode };
  const told: string[] = [];
  const hub = {
    request: async (op: string) => {
      told.push(op);
      return {};
    },
    call: async () => ({}),
  };
  const outputs = new OutputStores({ dir: join(agentDir, "commands"), log: new Logger("agent", () => undefined), retentionDays: () => 30 });
  outputs.attach(sessionId);
  registerSecretTools(pi, { mode: () => mode.now, agentDir, hub: hub as never, outputs });
  const ctx = {
    cwd: project,
    model: undefined,
    sessionManager: { getSessionId: () => sessionId, getSessionFile: () => undefined, getHeader: () => ({ id: sessionId, timestamp: new Date(0).toISOString() }) },
  } as unknown as ExtensionContext;
  let n = 0;
  return {
    mode,
    told,
    call: (name, params, toolCallId) => {
      const tool = tools.get(name);
      if (tool === undefined) {
        throw new Error(`${name} is not registered`);
      } else {
        return tool.execute(toolCallId ?? `codemode-1/${++n}`, params, undefined, undefined, ctx);
      }
    },
    end: (toolCallId) => {
      for (const handler of handlers.get("tool_execution_end") ?? []) {
        handler({ toolCallId });
      }
    },
  };
}

const text = (result: Result): string => result.content.map((block) => block.text).join("\n");

const value = (sessionId: string, name: string): string | undefined => sessionSecrets.env(sessionId)[name];

test("in PLAN nothing is loaded or saved; a name the session has not is refused; secret_info tells exactly one thing", async () => {
  const tools = secretTools("s-refusals");
  tools.mode.now = "plan";
  await assert.rejects(tools.call("secret_get", { name: "SR_TOKEN", from: { command: "printf 'value-1234'" } }), { message: SECRETS_PLAN_REFUSAL });
  await assert.rejects(tools.call("secret_set", { name: "SR_TOKEN", to: { secret: "user:a.env", variable: "A" } }), { message: SECRETS_PLAN_REFUSAL });
  assert.equal(value("s-refusals", "SR_TOKEN"), undefined);

  tools.mode.now = "build";
  await assert.rejects(tools.call("secret_set", { name: "SR_NONE", to: { secret: "user:a.env", variable: "A" } }), { message: unknownSecret("SR_NONE") });
  await assert.rejects(tools.call("secret_info", { name: "SR_NONE", character_count: true }), { message: unknownSecret("SR_NONE") });
  await assert.rejects(tools.call("secret_get", { name: "lower", from: { command: "printf 'value-1234'" } }), /not a variable name/);
  await tools.call("secret_get", { name: "SR_TOKEN", from: { command: "printf 'value-1234'" } });
  await assert.rejects(tools.call("secret_info", { name: "SR_TOKEN" }), /exactly one of .*; this call names none/);
  await assert.rejects(tools.call("secret_info", { name: "SR_TOKEN", character_count: true, sha256: true }), /this call names sha256, character_count/);
  await assert.rejects(tools.call("secret_info", { name: "SR_TOKEN", equals_secret: "SR_NONE" }), { message: unknownSecret("SR_NONE") });

  // telling works in PLAN too
  tools.mode.now = "plan";
  assert.equal((await tools.call("secret_info", { name: "SR_TOKEN", character_count: true })).structuredContent.character_count, 10);
});

test("secret_get: from harness's store, a cage by a file and by an env, a file whole and a .env variable; only the name answered", async () => {
  const tools = secretTools("s-sources");
  store.set("user:api.env", "API_TOKEN", "store-value-1");
  const fromStore = await tools.call("secret_get", { name: "SS_STORE", from: { secret: "user:api.env", variable: "API_TOKEN" } });
  assert.deepEqual(fromStore.structuredContent, { name: "SS_STORE" });
  assert.equal(value("s-sources", "SS_STORE"), "store-value-1");
  assert.doesNotMatch(text(fromStore), /store-value-1/);
  await assert.rejects(tools.call("secret_get", { name: "SS_X", from: { secret: "user:api.env", variable: "OTHER" } }), /no OTHER in user:api\.env/);
  await assert.rejects(tools.call("secret_get", { name: "SS_X", from: { secret: "deploy.env", variable: "A" } }), /a project's secret goes to the project's cage/);

  const cage = projectCage(join(project, "a"), ["app.env"]);
  cage.set("app.env", "APP_TOKEN", "cage-value-12");
  await tools.call("secret_get", { name: "SS_FILE_REF", from: { cage: "a", reference: "app.env", variable: "APP_TOKEN" } });
  await tools.call("secret_get", { name: "SS_ENV_REF", from: { cage: join(project, "a"), reference: "@dev", variable: "APP_TOKEN" } });
  assert.equal(value("s-sources", "SS_FILE_REF"), "cage-value-12");
  assert.equal(value("s-sources", "SS_ENV_REF"), "cage-value-12");

  writeFileSync(join(project, "token.txt"), "file-value-123\n");
  writeFileSync(join(project, "app.env"), "# a comment\nOTHER=x\nDB_PASSWORD=\"env-value-123\"\n");
  await tools.call("secret_get", { name: "SS_WHOLE", from: { file: "token.txt" } });
  await tools.call("secret_get", { name: "SS_VAR", from: { file: join(project, "app.env"), variable: "DB_PASSWORD" } });
  assert.equal(value("s-sources", "SS_WHOLE"), "file-value-123");
  assert.equal(value("s-sources", "SS_VAR"), "env-value-123");
  await assert.rejects(tools.call("secret_get", { name: "SS_X", from: { file: "app.env", variable: "MISSING" } }), /no MISSING in/);

  // loading under a name again replaces its value
  await tools.call("secret_get", { name: "SS_WHOLE", from: { file: "app.env", variable: "DB_PASSWORD" } });
  assert.equal(value("s-sources", "SS_WHOLE"), "env-value-123");
});

test("secret_get from a command: its stdout the value alone, never in its logs; its failure tells stderr and not stdout", async () => {
  const tools = secretTools("s-command");
  const loaded = await tools.call("secret_get", { name: "SC_OUT", from: { command: "printf 'command-value-1\\n' | cat; echo 'a note' >&2" } });
  assert.deepEqual(loaded.structuredContent, { name: "SC_OUT" });
  assert.equal(value("s-command", "SC_OUT"), "command-value-1");
  const logs = outputText("s-command");
  assert.doesNotMatch(logs, /command-value-1/);
  assert.match(logs, /a note/);
  assert.match(logs, /\[secret → \$SC_OUT: 15 bytes\]/);

  // the session's other secrets in its environment, as bash's
  await tools.call("secret_get", { name: "SC_AGAIN", from: { command: "printf '%s-x' \"$SC_OUT\"" } });
  assert.equal(value("s-command", "SC_AGAIN"), "command-value-1-x");

  const failed = tools.call("secret_get", { name: "SC_FAILED", from: { command: "printf 'leaked-value-1'; echo 'why it failed' >&2; exit 4" } });
  await assert.rejects(failed, (error: Error) => {
    assert.match(error.message, /^Not loaded: the command failed\.\nid: b\d+\nstate: failed\nexit_code: 4\n/);
    assert.match(error.message, /why it failed/);
    assert.doesNotMatch(error.message, /leaked-value-1/);
    return true;
  });
  assert.equal(value("s-command", "SC_FAILED"), undefined);
  assert.doesNotMatch(outputText("s-command"), /leaked-value-1/);
});

/** Every line a session's commands' output keeps, read from its store as any reader does. */
function outputText(sessionId: string): string {
  const reader = CommandOutputReader.openReadOnly(commandOutputPath(join(agentDir, "commands"), sessionId));
  try {
    return (reader?.commands() ?? []).flatMap((row) => reader?.readLines(row.key, { channels: ["stdout", "stderr", "file", "shown"] }) ?? []).map((line) => line.text).join("\n");
  } finally {
    reader?.close();
  }
}

test("a value that cannot be a session's secret is refused: empty, too short, a NUL byte, over 64 KiB", async () => {
  const tools = secretTools("s-values");
  writeFileSync(join(project, "empty.txt"), "\n");
  writeFileSync(join(project, "nul.txt"), "abc\0defgh");
  await assert.rejects(tools.call("secret_get", { name: "SV_X", from: { file: "empty.txt" } }), /Not loaded: the value is empty/);
  await assert.rejects(tools.call("secret_get", { name: "SV_X", from: { command: "printf 'abc'" } }), /Not loaded: the value must have at least 4 characters/);
  await assert.rejects(tools.call("secret_get", { name: "SV_X", from: { file: "nul.txt" } }), /NUL byte/);
  await assert.rejects(tools.call("secret_get", { name: "SV_X", from: { command: "head -c 70000 /dev/zero | tr '\\0' a" } }), /longer than 64 KiB/);
  assert.equal(value("s-values", "SV_X"), undefined);
});

test("secret_set: to harness's store within its boundary, harness's own refused; to a project's cage, its env's file only, never the store", async () => {
  const tools = secretTools("s-targets");
  await tools.call("secret_get", { name: "ST_TOKEN", from: { command: "printf 'saved-value-12'" } });

  const kept = await tools.call("secret_set", { name: "ST_TOKEN", to: { secret: "mcp:github.env", variable: "GITHUB_TOKEN" } });
  assert.deepEqual(kept.structuredContent, {
    name: "ST_TOKEN",
    kept_in: { store_root: storeRoot, secret: "mcp:github.env", variable: "GITHUB_TOKEN" },
    note: "commit the store's .cage/cage.yaml and .cage/store to carry it to the operator's other machines",
  });
  assert.equal(store.get("mcp:github.env", "GITHUB_TOKEN"), "saved-value-12");
  assert.deepEqual(store.plaintext(), [], "no plaintext copy left");
  assert.deepEqual(tools.told, ["secrets_check"], "the hub told");
  await tools.call("secret_set", { name: "ST_TOKEN", to: { secret: "user:mine.env", variable: "TOKEN" } });
  assert.equal(store.get("user:mine.env", "TOKEN"), "saved-value-12");
  await assert.rejects(tools.call("secret_set", { name: "ST_TOKEN", to: { secret: "harness:proxy.env", variable: "HARNESS_PROVIDER_PROXY" } }), /harness's own secrets are written by the program that keeps them/);
  await assert.rejects(tools.call("secret_set", { name: "ST_TOKEN", to: { secret: "mcp:gitlab.env", variable: "TOKEN" } }), /no server gitlab/);
  await assert.rejects(tools.call("secret_set", { name: "ST_TOKEN", to: { secret: "deploy.env", variable: "TOKEN" } }), /a project's secret goes to the project's cage/);

  const cage = projectCage(join(project, "b"), ["deploy.env"]);
  const saved = await tools.call("secret_set", { name: "ST_TOKEN", to: { cage: "b", reference: "deploy.env", variable: "DEPLOY_TOKEN" } });
  assert.deepEqual(saved.structuredContent, { name: "ST_TOKEN", kept_in: { cage: join(project, "b"), reference: "deploy.env", variable: "DEPLOY_TOKEN" }, note: "commit the cage's .cage/cage.yaml and .cage/store" });
  assert.equal(cage.value("deploy.env", "DEPLOY_TOKEN"), "saved-value-12");
  assert.ok(existsSync(join(project, "b", ".cage", "store", "files", "default", "deploy.env.cage")), "encrypted");
  await assert.rejects(tools.call("secret_set", { name: "ST_TOKEN", to: { cage: "b", reference: "other.env", variable: "A" } }), /other\.env is in no env of .*cage\.yaml/);
  await assert.rejects(tools.call("secret_set", { name: "ST_TOKEN", to: { cage: storeRoot, reference: "user:x.env", variable: "A" } }), /is harness's store/);
  assert.doesNotMatch(JSON.stringify([kept, saved]), /saved-value-12/);
});

test("secret_info: its SHA-256, length, a match, an equality; a 0600 file removed when its codemode call ends", async () => {
  const tools = secretTools("s-info");
  await tools.call("secret_get", { name: "SI_A", from: { command: "printf 'ghp_0123456789abcdef'" } });
  await tools.call("secret_get", { name: "SI_B", from: { command: "printf 'ghp_0123456789abcdef'" } });
  await tools.call("secret_get", { name: "SI_C", from: { command: "printf 'another-value'" } });
  const info = async (params: Record<string, unknown>, toolCallId?: string): Promise<Record<string, unknown>> => (await tools.call("secret_info", { name: "SI_A", ...params }, toolCallId)).structuredContent;

  assert.deepEqual(await info({ sha256: true }), { name: "SI_A", sha256: createHash("sha256").update("ghp_0123456789abcdef").digest("hex") });
  assert.deepEqual(await info({ character_count: true }), { name: "SI_A", character_count: 20 });
  assert.deepEqual(await info({ regex: "^ghp_[0-9a-f]{16}$" }), { name: "SI_A", matches_regex: true });
  assert.deepEqual(await info({ regex: "^glpat-" }), { name: "SI_A", matches_regex: false });
  assert.deepEqual(await info({ equals_secret: "SI_B" }), { name: "SI_A", values_equal: true });
  assert.deepEqual(await info({ equals_secret: "SI_C" }), { name: "SI_A", values_equal: false });
  await assert.rejects(info({ regex: "(" }), /Invalid regular expression/);

  const file = String((await info({ file: true }, "codemode-7/1")).path);
  assert.equal(readFileSync(file, "utf8"), "ghp_0123456789abcdef");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  tools.end("codemode-7/1"); // a nested call's end: not the one the file goes with
  assert.ok(existsSync(file));
  tools.end("codemode-7");
  assert.equal(existsSync(file), false, "removed when its codemode call ended");
  await assert.rejects(info({ file: true }, "direct-call"), /file works only inside a codemode call/);
});
