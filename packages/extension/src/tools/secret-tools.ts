// The harness_secrets tools: the session's secrets (secrets.ts) as the one place of exchange, for
// codemode only — exposed as harness_settings' are, never declared to the model, and open without a
// skill: the prompt's Secrets rule says when to use them. A secret is loaded into the session from
// harness's store, any cage, a file or a command's stdout; saved from it to harness's store (a user's
// or an MCP server's, through the same code as `harness secret set`) or a project's cage; and told
// about (its hash, length, a match, an equality, a file for a tool that takes only a path) — its
// value never in an argument, a log or an answer. Loading and saving are BUILD's; telling works in
// both modes.

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CageRoot, SecretsStore } from "#store/secrets.ts";
import { secretValueProblem } from "#protocol/interactions.ts";
import { SECRETS_ROOT_ENV } from "#protocol/secrets.ts";
import type { RunMode } from "#protocol/state.ts";
import { mcpServersOf } from "#store/pi-files.ts";
import { scratchWorkspaceRoot } from "../core/authorize.ts";
import { registerOwnTool } from "../core/tool-texts.ts";
import type { HubRequests } from "../host.ts";
import { toYaml } from "../core/yaml.ts";
import type { OutputStores } from "../tasks/output-stores.ts";
import { BASH_MAX_S, bashState } from "./builtins.ts";
import { commandEnv, CommandOutput, runToEnd } from "./run.ts";
import { secretNameProblem, sessionSecrets } from "./secrets.ts";
import { shellLaunch } from "./shell.ts";

export type SecretToolsDeps = {
  /** The run's mode: in PLAN a secret is neither loaded nor saved. */
  mode(): RunMode;
  /** The agent's directory: its mcp.json names the servers whose secrets harness's store keeps. */
  agentDir: string;
  /** The hub, told when its store changed (`secrets_check`). */
  hub: HubRequests;
  /** The session's store of output: a command's stderr and its statuses go there, as a bash call's. */
  outputs: OutputStores;
};

export const SECRETS_NAMESPACE = { name: "harness_secrets" };

export const SECRETS_PLAN_REFUSAL = "Secrets are loaded and saved in BUILD only: in PLAN agree it with the operator, it is done in BUILD.";

/** The refusal of a name the session holds no secret under. */
export function unknownSecret(name: string): string {
  return `No secret $${name} in this session: load it with secret_get or ask the operator with ask_secret.`;
}

/** The longest value a session keeps: every command gets it in its environment, whose strings the system limits. */
export const SECRET_MAX_BYTES = 64 * 1024;

/** Where `secret_info { file }` puts its files, in the session workspace. */
const FILES_DIR = "secret-files";

const TOO_LONG = `the value is longer than ${SECRET_MAX_BYTES / 1024} KiB: every command of the session gets it in its environment`;

/** Why a value cannot be a secret of the session, or undefined when it can. */
function valueProblem(value: string): string | undefined {
  if (value === "") {
    return "the value is empty";
  } else if (value.includes("\0")) {
    return "the value holds a NUL byte, which no environment variable can";
  } else if (Buffer.byteLength(value) > SECRET_MAX_BYTES) {
    return TOO_LONG;
  } else {
    const problem = secretValueProblem(value);
    return problem !== undefined ? `the value must have ${problem}` : undefined;
  }
}

/** A text without its last line break: a file's or a command's output as a value. */
function withoutLastBreak(text: string): string {
  return text.replace(/\r?\n$/, "");
}

/** harness's store of secrets, as the hub gives its root to its agents. */
function harnessStore(): SecretsStore {
  const root = process.env[SECRETS_ROOT_ENV];
  if (root === undefined || root === "") {
    throw new Error(`harness's store of secrets is not set up for this hub (no ${SECRETS_ROOT_ENV})`);
  } else {
    return new SecretsStore({ root, env: process.env });
  }
}

/** A path as it really is, or as it is given where it does not resolve. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

type From = { secret: string; variable: string } | { cage: string; reference: string; variable: string } | { file: string; variable?: string } | { command: string };

type To = { secret: string; variable: string } | { cage: string; reference: string; variable: string };

type InfoParams = { name: string; sha256?: true; character_count?: true; regex?: string; equals_secret?: string; file?: true };

const FromSchema = Type.Union([
  Type.Object({ secret: Type.String(), variable: Type.String() }, { additionalProperties: false }),
  Type.Object({ cage: Type.String(), reference: Type.String(), variable: Type.String() }, { additionalProperties: false }),
  Type.Object({ file: Type.String(), variable: Type.Optional(Type.String()) }, { additionalProperties: false }),
  Type.Object({ command: Type.String() }, { additionalProperties: false }),
]);

const ToSchema = Type.Union([
  Type.Object({ secret: Type.String(), variable: Type.String() }, { additionalProperties: false }),
  Type.Object({ cage: Type.String(), reference: Type.String(), variable: Type.String() }, { additionalProperties: false }),
]);

/** Where secret_set kept a secret, as its answer tells it. */
const KeptInSchema = Type.Union([
  Type.Object({ store_root: Type.String(), secret: Type.String(), variable: Type.String() }),
  Type.Object({ cage: Type.String(), reference: Type.String(), variable: Type.String() }),
]);

/** The files `secret_info { file }` made, by the codemode call each goes with; removed when it ends. */
class HeldFiles {
  private readonly byCall = new Map<string, string[]>();

  add(call: string, path: string): void {
    this.byCall.set(call, [...(this.byCall.get(call) ?? []), path]);
  }

  /** A call's files removed (it ended); none: nothing to do. */
  end(call: string): void {
    const paths = this.byCall.get(call);
    if (paths !== undefined) {
      this.byCall.delete(call);
      for (const path of paths) {
        rmSync(path, { force: true });
      }
    } else {
      // a call that made no file
    }
  }

  /** Every file removed (the session ends). */
  endAll(): void {
    for (const call of [...this.byCall.keys()]) {
      this.end(call);
    }
  }
}

/** The value of a source, never shown: from harness's store, a cage, a file or a command's stdout. */
type LoadCall = { toolCallId: string; signal: AbortSignal | undefined; ctx: ExtensionContext; agentDir: string; outputs: OutputStores };

async function loadedValue(from: From, name: string, call: LoadCall): Promise<string> {
  if ("secret" in from) {
    const value = harnessStore().get(from.secret, from.variable);
    if (value === undefined) {
      throw new Error(`Not loaded: no ${from.variable} in ${from.secret}`);
    } else {
      return value;
    }
  } else if ("cage" in from) {
    const value = new CageRoot({ root: resolve(call.ctx.cwd, from.cage), env: process.env }).value(from.reference, from.variable);
    if (value === undefined) {
      throw new Error(`Not loaded: no ${from.variable} in ${from.reference}`);
    } else {
      return value;
    }
  } else if ("file" in from) {
    const path = resolve(call.ctx.cwd, from.file);
    const text = readFileSync(path, "utf8");
    if (from.variable === undefined) {
      return withoutLastBreak(text);
    } else {
      const value = parseEnv(text)[from.variable];
      if (value === undefined) {
        throw new Error(`Not loaded: no ${from.variable} in ${path}`);
      } else {
        return value;
      }
    }
  } else {
    return commandValue(from.command, name, call);
  }
}

/**
 * A command's stdout as a value: run as bash runs it (the session's shell, environment and secrets,
 * its output in the session's store as a bash call's, `b<N>`), but not recorded — a value piped or
 * redirected would be in its output — and its stdout taken here alone: its output has its stderr, its
 * status and a line saying where its stdout went.
 */
async function commandValue(command: string, name: string, call: LoadCall): Promise<string> {
  const { ctx, agentDir } = call;
  // its stderr masked as any command's (the secrets the session holds already: the value it loads is not one yet);
  // the session's id taken now, as every mask of a command's output takes it: nothing that runs on holds the call's context
  const sessionId = ctx.sessionManager.getSessionId();
  const writer = call.outputs.own();
  const startedAt = Date.now();
  const output = new CommandOutput(
    { writer, ...writer.begin({ kind: "bash", toolCallId: call.toolCallId, command, startedAt, terminal: false }) },
    { command, plain: "its stdout is a secret's value: not recorded" },
    { startedAt, mask: (text) => sessionSecrets.maskText(sessionId, text) },
  );
  const taken: Buffer[] = [];
  let bytes = 0;
  const end = await runToEnd({
    command,
    cwd: ctx.cwd,
    shell: shellLaunch(ctx.cwd, agentDir),
    env: commandEnv(ctx, agentDir),
    output,
    ...(call.signal !== undefined ? { signal: call.signal } : {}),
    timeoutMs: BASH_MAX_S * 1000,
    stdout: (chunk) => {
      bytes += chunk.length;
      if (bytes <= SECRET_MAX_BYTES + 2) {
        taken.push(chunk);
      } else {
        // too long to be a value already: its length is all that counts
      }
    },
  });
  if (end.how === "handed") {
    throw new Error("Not loaded: the command was handed over"); // no handover is offered: it cannot come
  } else {
    const verdict = output.verdict(end.exitCode);
    writer.ended(output.record.key, {
      state: bashState(end, verdict),
      ...(verdict.exitCode !== undefined ? { exitCode: verdict.exitCode } : {}),
      ...(end.signal !== undefined ? { signal: end.signal } : {}),
      endedAt: Date.now(),
    });
    if (end.how !== "exit" || end.signal !== undefined || verdict.failed !== undefined) {
      const { id, ...shown } = output.view();
      const view = {
        id,
        state: bashState(end, verdict),
        ...(verdict.exitCode !== undefined ? { exit_code: verdict.exitCode } : {}),
        ...(end.signal !== undefined ? { signal: end.signal } : {}),
        ...(end.how === "exit" && end.signal === undefined && verdict.failed !== undefined ? { failed_command: verdict.failed.command } : {}),
        ...shown,
      };
      throw new Error(`Not loaded: the command failed.\n${toYaml(view)}`);
    } else if (bytes > SECRET_MAX_BYTES + 2) {
      throw new Error(`Not loaded: ${TOO_LONG}`);
    } else {
      const value = withoutLastBreak(Buffer.concat(taken).toString("utf8"));
      output.note(`[secret → $${name}: ${Buffer.byteLength(value)} bytes]`);
      output.record.writer.flush();
      return value;
    }
  }
}

/** A session's secret saved where `to` names: where it went, and what is left to do. */
async function savedTo(to: To, value: string, deps: SecretToolsDeps, ctx: ExtensionContext): Promise<{ kept_in: Record<string, string>; note: string }> {
  if ("secret" in to) {
    const store = harnessStore();
    const problems: string[] = [];
    const servers = mcpServersOf(join(deps.agentDir, "mcp.json"), problems);
    store.keep(to.secret, to.variable, value, { mcpServers: servers, harnessOwn: false });
    let told = "";
    try {
      await deps.hub.request("secrets_check", {});
    } catch (error) {
      told = `; the running hub takes it at its next start (${error instanceof Error ? error.message : String(error)})`;
    }
    return {
      kept_in: { store_root: store.root, secret: to.secret, variable: to.variable },
      note: `commit the store's .cage/cage.yaml and .cage/store to carry it to the operator's other machines${told}`,
    };
  } else {
    const dir = resolve(ctx.cwd, to.cage);
    const storeRoot = process.env[SECRETS_ROOT_ENV];
    if (storeRoot !== undefined && storeRoot !== "" && real(dir) === real(storeRoot)) {
      throw new Error(`Not saved: ${dir} is harness's store: save to it with \`secret\` and \`variable\``);
    } else {
      const cage = new CageRoot({ root: dir, env: process.env });
      if (cage.envsOf(to.reference).length === 0) {
        throw new Error(`Not saved: ${to.reference} is in no env of ${join(dir, ".cage", "cage.yaml")}, so cage would keep it unencrypted: it is added to an env there first`);
      } else {
        cage.set(to.reference, to.variable, value);
        return { kept_in: { cage: dir, reference: to.reference, variable: to.variable }, note: "commit the cage's .cage/cage.yaml and .cage/store" };
      }
    }
  }
}

/** The codemode call a nested call belongs to: its id up to the last `/` (pi's `<parent>/<n>`). */
function parentCall(toolCallId: string): string | undefined {
  const at = toolCallId.lastIndexOf("/");
  return at > 0 ? toolCallId.slice(0, at) : undefined;
}

/** What `secret_info` tells of a value, a form at a time: its fields. */
async function told(params: InfoParams, value: string, call: { sessionId: string; toolCallId: string; ctx: ExtensionContext; files: HeldFiles }): Promise<Record<string, string | number | boolean>> {
  const name = params.name;
  if (params.sha256 === true) {
    return { sha256: createHash("sha256").update(value).digest("hex") };
  } else if (params.character_count === true) {
    return { character_count: [...value].length };
  } else if (params.regex !== undefined) {
    return { matches_regex: new RegExp(params.regex).test(value) };
  } else if (params.equals_secret !== undefined) {
    const other = params.equals_secret;
    if (!sessionSecrets.has(call.sessionId, other)) {
      throw new Error(unknownSecret(other));
    } else {
      return { values_equal: sessionSecrets.values(call.sessionId, [other])[other] === value };
    }
  } else if (params.file === true) {
    const parent = parentCall(call.toolCallId);
    if (parent === undefined) {
      throw new Error("file works only inside a codemode call: its file is removed when that call ends");
    } else {
      const dir = join(await scratchWorkspaceRoot(call.ctx), FILES_DIR);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, `${name}-${randomUUID()}`);
      writeFileSync(file, value, { mode: 0o600, flag: "wx" });
      call.files.add(parent, file);
      return { path: file, note: "mode 0600, removed when this codemode call ends" };
    }
  } else {
    throw new Error("secret_info tells one of sha256, character_count, regex, equals_secret or file");
  }
}

/** The three tools of the namespace, their texts the instruction set's; every agent has them, subagents too. */
export function registerSecretTools(pi: ExtensionAPI, deps: SecretToolsDeps): void {
  const files = new HeldFiles();
  pi.on("tool_execution_end", (event) => {
    files.end(event.toolCallId);
  });
  pi.on("session_shutdown", () => {
    files.endAll();
  });

  registerOwnTool(pi, {
    name: "secret_get",
    label: "Load secret",
    parameters: Type.Object({ from: FromSchema, name: Type.String() }),
    outputSchema: Type.Object({ name: Type.String() }),
    exposure: "codemode",
    namespace: SECRETS_NAMESPACE,
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async execute(toolCallId, params: { from: From; name: string }, signal, _onUpdate, ctx) {
      const nameProblem = secretNameProblem(params.name);
      if (deps.mode() === "plan") {
        throw new Error(SECRETS_PLAN_REFUSAL);
      } else if (nameProblem !== undefined) {
        throw new Error(nameProblem);
      } else {
        const value = await loadedValue(params.from, params.name, { toolCallId, signal, ctx, agentDir: deps.agentDir, outputs: deps.outputs });
        const problem = valueProblem(value);
        if (problem !== undefined) {
          throw new Error(`Not loaded: ${problem}`);
        } else {
          sessionSecrets.set(ctx.sessionManager.getSessionId(), params.name, value);
          return {
            content: [{ type: "text", text: `Loaded $${params.name}: every bash command of this session gets it.` }],
            details: undefined,
            structuredContent: { name: params.name } as never,
          };
        }
      }
    },
  });

  registerOwnTool(pi, {
    name: "secret_set",
    label: "Save secret",
    parameters: Type.Object({ name: Type.String(), to: ToSchema }),
    outputSchema: Type.Object({ name: Type.String(), kept_in: KeptInSchema, note: Type.String() }),
    exposure: "codemode",
    namespace: SECRETS_NAMESPACE,
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async execute(_toolCallId, params: { name: string; to: To }, _signal, _onUpdate, ctx) {
      const sessionId = ctx.sessionManager.getSessionId();
      if (deps.mode() === "plan") {
        throw new Error(SECRETS_PLAN_REFUSAL);
      } else if (!sessionSecrets.has(sessionId, params.name)) {
        throw new Error(unknownSecret(params.name));
      } else {
        const value = sessionSecrets.values(sessionId, [params.name])[params.name] ?? "";
        const saved = { name: params.name, ...(await savedTo(params.to, value, deps, ctx)) };
        return { content: [{ type: "text", text: toYaml(saved) }], details: undefined, structuredContent: saved as never };
      }
    },
  });

  registerOwnTool(pi, {
    name: "secret_info",
    label: "About a secret",
    parameters: Type.Object({
      name: Type.String(),
      sha256: Type.Optional(Type.Literal(true)),
      character_count: Type.Optional(Type.Literal(true)),
      regex: Type.Optional(Type.String()),
      equals_secret: Type.Optional(Type.String()),
      file: Type.Optional(Type.Literal(true)),
    }),
    outputSchema: Type.Object({
      name: Type.String(),
      sha256: Type.Optional(Type.String()),
      character_count: Type.Optional(Type.Integer({ minimum: 0 })),
      matches_regex: Type.Optional(Type.Boolean()),
      values_equal: Type.Optional(Type.Boolean()),
      path: Type.Optional(Type.String()),
      note: Type.Optional(Type.String()),
    }),
    exposure: "codemode",
    namespace: SECRETS_NAMESPACE,
    annotations: { readOnlyHint: true, openWorldHint: false },
    async execute(toolCallId, params: InfoParams, _signal, _onUpdate, ctx) {
      const sessionId = ctx.sessionManager.getSessionId();
      const forms = (["sha256", "character_count", "regex", "equals_secret", "file"] as const).filter((form) => params[form] !== undefined);
      if (forms.length !== 1) {
        throw new Error(`secret_info tells exactly one of sha256, character_count, regex, equals_secret or file; this call names ${forms.length === 0 ? "none" : forms.join(", ")}`);
      } else if (!sessionSecrets.has(sessionId, params.name)) {
        throw new Error(unknownSecret(params.name));
      } else {
        const value = sessionSecrets.values(sessionId, [params.name])[params.name] ?? "";
        const answer = { name: params.name, ...(await told(params, value, { sessionId, toolCallId, ctx, files })) };
        return { content: [{ type: "text", text: toYaml(answer) }], details: undefined, structuredContent: answer as never };
      }
    },
  });
}
