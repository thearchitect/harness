// How harness runs the user's own, unmodified Claude Code as a model (the claude-code provider):
// headless stream-json, none of its own tools (harness's come over MCP and pi runs them), harness's
// system prompt in place of its own, none of the user's or the project's Claude settings, hooks or
// plugins, harness's messages delivered as written, thinking as text, no compaction of its own
// (magic-context's), the environment without API billing variables, and the checks before a start
// (installed, new enough, logged in with a Claude subscription).
// https://code.claude.com/docs/en/cli-reference, https://code.claude.com/docs/en/env-vars,
// the Agent SDK's options for the same binary (verbatimPrompts, resumeSessionAt, thinking.display)

import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { providerGateEnv } from "../core/provider-gate.ts";

const run = promisify(execFile);

/**
 * The oldest Claude Code with everything harness uses, the release its tests run (nix/claude-code.json):
 * the tool use id of an MCP call in its `_meta` (`claudecode/toolUseId`), `--system-prompt-snapshot`,
 * the instruction files setting under cc-plugin-agents-md@builtin, `client_composed` messages,
 * `--resume-session-at` with `--resume-drops-turn`, `--thinking-display`.
 */
export const MIN_CLAUDE_VERSION = "2.1.332";

/** The MCP server harness's tools come from: Claude names them `mcp__harness__<tool>`. */
export const MCP_SERVER = "harness";
export const MCP_PREFIX = `mcp__${MCP_SERVER}__`;

/**
 * Claude's tools that stay even with `--tools ""` while MCP tools are there (EndConversation), and
 * its tool search (harness's tools load upfront).
 */
export const DISALLOWED_TOOLS = ["EndConversation", "ToolSearch"];

/**
 * Claude's settings for a harness run (the only ones: `--setting-sources ""` leaves the user's and
 * the project's out): no instruction files of its own (`managed-only`: no CLAUDE.md, AGENTS.md or
 * rules of the user and project; the prompt carries the project context harness loaded), no auto
 * memory and no hooks of its own.
 * https://code.claude.com/docs/en/memory, https://code.claude.com/docs/en/settings-reference
 */
export const CLAUDE_SETTINGS = {
  pluginConfigs: { "cc-plugin-agents-md@builtin": { options: { instructionFiles: "managed-only" } } },
  autoMemoryEnabled: false,
  disableAllHooks: true,
};

/** Variables that would bill an API account or reroute Claude: never passed to it. */
export const BILLING_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
];

/**
 * Variables that would override what harness chooses (the model, its effort, thinking, compaction,
 * how long harness's tools may run, the prompt and tools of its own): never passed either.
 */
export const OWNED_VARIABLES = [
  "ANTHROPIC_MODEL",
  "CLAUDE_CODE_EFFORT_LEVEL",
  "CLAUDE_CODE_DISABLE_THINKING",
  "MAX_THINKING_TOKENS",
  "DISABLE_COMPACT",
  "DISABLE_AUTO_COMPACT",
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  "MCP_TOOL_TIMEOUT",
  "CLAUDE_CODE_SIMPLE",
];

/**
 * What harness sets in Claude's environment: harness's tools wait for pi as long as pi runs them (no
 * idle cut of an MCP call, 30 minutes by default) and return results up to Claude's ceiling; no git
 * instructions or status, advisor model, session recap or compaction of Claude's own; a wait for
 * the subscription's limit is waited out (`api_retry` events: harness asks the operator).
 */
export const CLAUDE_ENV = {
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0",
  MAX_MCP_OUTPUT_TOKENS: "200000",
  CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
  CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1",
  CLAUDE_CODE_ENABLE_AWAY_SUMMARY: "0",
  DISABLE_COMPACT: "1",
  CLAUDE_CODE_RETRY_WATCHDOG: "1",
};

export function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] => (version.match(/\d+(\.\d+)*/)?.[0] ?? "0").split(".").map(Number);
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    } else {
      // equal so far
    }
  }
  return 0;
}

/**
 * A new session's id, or the session resumed: as it is, or forked (a new session of its own) —
 * cut back after the entry `at` (the end of a turn), the turn dropped with it named (`drops`: the
 * CLI refuses the cut when more than that turn would go).
 */
export type LaunchSession = { id: string; resume: false } | { id: string; resume: true; fork: false } | { id: string; resume: true; fork: true; at?: string; drops?: string };

export type LaunchOptions = {
  session: LaunchSession;
  model: string;
  /** Claude's effort; undefined: its default. */
  effort: string | undefined;
  /** The bridge's command (`harness claude-bridge` or its equivalent), as argv. */
  bridge: string[];
  systemPrompt: string;
};

export function claudeArgs(options: LaunchOptions): string[] {
  const mcp = { mcpServers: { [MCP_SERVER]: { type: "stdio", command: options.bridge[0], args: [...options.bridge.slice(1), "mcp"] } } };
  const session = options.session;
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    // text and thinking as they come: the message being written
    "--include-partial-messages",
    // harness's messages back with their ids: where a turn starts
    "--replay-user-messages",
    // the thinking's text, not only its updates
    "--thinking-display",
    "summarized",
    "--model",
    options.model,
    ...(options.effort !== undefined ? ["--effort", options.effort] : []),
    "--tools",
    "",
    "--disallowedTools",
    DISALLOWED_TOOLS.join(","),
    // harness's gates decide on its tools: pi runs them
    "--allowedTools",
    `mcp__${MCP_SERVER}`,
    "--setting-sources",
    "",
    "--settings",
    JSON.stringify(CLAUDE_SETTINGS),
    "--mcp-config",
    JSON.stringify(mcp),
    "--strict-mcp-config",
    "--system-prompt",
    options.systemPrompt,
    // a resumed session takes the prompt given now, not the one it started with
    "--system-prompt-snapshot",
    "off",
    ...sessionArgs(session),
  ];
}

function sessionArgs(session: LaunchSession): string[] {
  if (!session.resume) {
    return ["--session-id", session.id];
  } else if (!session.fork) {
    return ["--resume", session.id];
  } else {
    return [
      "--resume",
      session.id,
      "--fork-session",
      ...(session.at !== undefined ? [`--resume-session-at=${session.at}`] : []),
      ...(session.at !== undefined && session.drops !== undefined ? [`--resume-drops-turn=${session.drops}`] : []),
    ];
  }
}

/** The process environment for Claude: without billing and harness-owned variables, with harness's (no thinking when off), with the bridge's address. */
export function claudeEnv(base: Record<string, string | undefined>, options: { socket: string; token: string; thinking: boolean }): Record<string, string | undefined> {
  return {
    ...without(base, OWNED_VARIABLES),
    ...CLAUDE_ENV,
    // https://code.claude.com/docs/en/env-vars: 0 turns thinking off where the model allows it
    ...(options.thinking ? {} : { MAX_THINKING_TOKENS: "0" }),
    HARNESS_BRIDGE_SOCKET: options.socket,
    HARNESS_BRIDGE_TOKEN: options.token,
    // a provider of the agent's: its requests (OAuth's refresh too) through the hub's gateway, as the
    // agent's own (https://code.claude.com/docs/en/network-config: every request but loopback's)
    ...providerGateEnv(),
  };
}

/** An environment without the variables that would bill Claude Code by API key, and without `more`. */
function without(base: Record<string, string | undefined>, more: string[] = []): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(base)) {
    if (!BILLING_VARIABLES.includes(name) && !more.includes(name)) {
      env[name] = value;
    } else {
      // never passed
    }
  }
  return env;
}

export type Preflight = { ok: true; version: string } | { ok: false; message: string };

/** The executable a command runs: itself with a slash, else the first executable of that name on PATH. */
export function resolveCommand(command: string, path: string | undefined): string | undefined {
  const candidates = command.includes("/") ? [command] : (path ?? "").split(delimiter).filter((dir) => dir !== "").map((dir) => join(dir, command));
  return candidates.find((candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

/** The claude command harness runs (HARNESS_CLAUDE overrides it). */
export function claudeCommand(env: Record<string, string | undefined> = process.env): string {
  return env.HARNESS_CLAUDE ?? "claude";
}

/** Successful checks by executable and its modification time: an update or reinstall checks again. */
const passed = new Map<string, Preflight & { ok: true }>();

/**
 * Claude Code installed, new enough, and logged in with a Claude subscription — asked in the
 * environment Claude will run in (an API key variable would make it report key authentication).
 * A success is kept for the same executable (a logout later shows in the run's own error); a
 * failure is asked again next time.
 */
export async function preflight(command: string, base: Record<string, string | undefined> = process.env): Promise<Preflight> {
  const executable = resolveCommand(command, base.PATH);
  const key = executable !== undefined ? `${executable}\0${statSync(executable).mtimeMs}` : undefined;
  const known = key !== undefined ? passed.get(key) : undefined;
  if (executable === undefined) {
    return { ok: false, message: notInstalled };
  } else if (known !== undefined) {
    return known;
  } else {
    const checked = await check(executable, realpathSync(executable), base);
    if (checked.ok && key !== undefined) {
      passed.set(key, checked);
    } else {
      // asked again next time
    }
    return checked;
  }
}

const notInstalled = "Claude Code is not installed (no `claude` on PATH): install it as Anthropic documents (https://code.claude.com/docs/en/setup), then log in with `claude auth login`.";

/** How to update the Claude Code at this real path: Nix installs it read-only, `claude update` cannot change it. */
export function updateAdvice(realPath: string): string {
  if (realPath.startsWith("/nix/store/")) {
    return `Claude Code comes from Nix (${realPath}): update the package in your Nix configuration (\`claude update\` cannot change the Nix store).`;
  } else {
    return "update Claude Code (`claude update`).";
  }
}

/** `claude auth status`'s JSON: logged out, it exits 1 with the same JSON. */
async function authStatus(command: string, env: Record<string, string | undefined>): Promise<string> {
  try {
    return (await run(command, ["auth", "status"], { timeout: 20_000, env })).stdout;
  } catch (error) {
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === "string" && stdout.trim().startsWith("{")) {
      return stdout;
    } else {
      throw error;
    }
  }
}

async function check(command: string, realPath: string, base: Record<string, string | undefined>): Promise<Preflight> {
  const env = without(base);
  let version: string;
  try {
    version = (await run(command, ["--version"], { timeout: 20_000, env })).stdout.trim();
  } catch {
    return { ok: false, message: notInstalled };
  }
  if (compareVersions(version, MIN_CLAUDE_VERSION) < 0) {
    return { ok: false, message: `Claude Code ${version} is older than ${MIN_CLAUDE_VERSION}: ${updateAdvice(realPath)}` };
  } else {
    try {
      const status = JSON.parse(await authStatus(command, env)) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string };
      // its own login (`claude auth login`) or a subscription's long-lived token (`claude setup-token`)
      if (status.loggedIn === true && (status.authMethod === "claude.ai" || status.authMethod === "oauth_token") && status.apiProvider === "firstParty") {
        return { ok: true, version };
      } else {
        return { ok: false, message: "Claude Code is not logged in with a Claude subscription: run `claude auth login` (harness runs Claude only on your own subscription)." };
      }
    } catch (error) {
      return { ok: false, message: `\`claude auth status\` failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
}
