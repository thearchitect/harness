// A fake `claude` for tests of the claude engine: the same command line, stream-json in and out,
// the PreToolUse hook and the MCP server from its flags, control requests (interrupt, stop_task).
// Its behavior is a script (HARNESS_FAKE_CLAUDE_SCRIPT: a JSON array of runs, one per message it
// receives; each run an array of steps). Every start is logged to HARNESS_FAKE_CLAUDE_LOG (argv,
// environment, pid) for invariants, every message it receives to `${log}.inputs`, its end by a
// signal to `${log}.exits`. As the real one (checked against Claude Code 2.1.303): a message that
// comes while a run plays is taken within that run (its final text answers it, one result); the
// PreToolUse hook runs for the tools its matcher names, and its failure blocks the tool with
// `onFailure: "block"`.
//
// Steps: { text } · { edit: { file_path, old_string?, new_string?, content? } } (asks the hook,
// writes when allowed) · { mcp: { name, arguments } } (calls harness's MCP tool) · { limit: true }
// (waits for its limit until interrupted; `{ until: path }`: or until that file exists, then goes
// on) · { task: { id, command } } (a background task until stopped) · { awaitInput: true } (waits
// for a message within the run) · { sleep: ms } · { raw: [lines] } (stream-json lines as they are:
// thinking, partial messages, a Task with its subagent's steps; session_id is filled in).

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

type Step =
  | { text: string }
  | { edit: { file_path: string; old_string?: string; new_string?: string; content?: string } }
  | { mcp: { name: string; arguments: Record<string, unknown> } }
  | { limit: true | { until: string } }
  | { task: { id: string; command: string } }
  | { awaitInput: true }
  | { raw: Record<string, unknown>[] }
  | { sleep: number };

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

function out(message: object): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** How this Claude Code presents itself: `${script}.state` (JSON) changes it between tests. */
type FakeState = { version?: string; auth?: "ok" | "out"; keySource?: string; /** "ignore": no answer to an interrupt (only signals end it). */ interrupt?: "ignore" };
const state = ((): FakeState => {
  try {
    return JSON.parse(readFileSync(`${process.env.HARNESS_FAKE_CLAUDE_SCRIPT}.state`, "utf8")) as FakeState;
  } catch {
    return {};
  }
})();

if (argv[0] === "--version") {
  process.stdout.write(`${state.version ?? "2.1.303"} (Claude Code)\n`);
  process.exit(0);
} else if (argv[0] === "auth" && argv[1] === "status") {
  // as the real one: an API key in the environment wins over the subscription's login
  const loggedIn = state.auth !== "out" || process.env.ANTHROPIC_API_KEY !== undefined;
  const authMethod = process.env.ANTHROPIC_API_KEY !== undefined ? "api_key" : loggedIn ? "claude.ai" : "none";
  process.stdout.write(JSON.stringify({ loggedIn, authMethod, apiProvider: "firstParty" }));
  process.exit(0);
} else {
  // the headless run below
}

const log = process.env.HARNESS_FAKE_CLAUDE_LOG;
if (log !== undefined) {
  appendFileSync(log, `${JSON.stringify({ argv, env: process.env, pid: process.pid })}\n`);
} else {
  // not logged
}
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => {
    if (log !== undefined) {
      appendFileSync(`${log}.exits`, `${JSON.stringify({ pid: process.pid, signal })}\n`);
    } else {
      // not logged
    }
    mcp?.kill();
    process.exit(128 + (signal === "SIGTERM" ? 15 : signal === "SIGINT" ? 2 : 1));
  });
}

const session = flag("--session-id") ?? flag("--resume") ?? "fake-session";
const settings = JSON.parse(flag("--settings") ?? "{}") as { hooks?: { PreToolUse?: { matcher?: string; hooks: { command: string; onFailure?: "continue" | "block" }[] }[] } };
const preToolUse = settings.hooks?.PreToolUse?.[0];
const hookCommand = preToolUse?.hooks[0]?.command;
const mcpServer = (JSON.parse(flag("--mcp-config") ?? "{}") as { mcpServers?: Record<string, { command: string; args: string[] }> }).mcpServers?.harness;
const runs = JSON.parse(readFileSync(process.env.HARNESS_FAKE_CLAUDE_SCRIPT ?? "/dev/null", "utf8") || "[]") as Step[][];
let runIndex = 0;
let initialized = false;
let interrupted = false;
/** A run plays: messages that come now are taken within it. */
let playing = false;
const steered: string[] = [];
let inputCame: (() => void) | undefined;
let wake: (() => void) | undefined;
const tasks = new Set<string>();
let toolCounter = 0;

function hook(toolName: string, input: Record<string, unknown>): { decision: "allow" | "deny"; reason: string } {
  const matcher = preToolUse?.matcher ?? "*";
  if (hookCommand === undefined || (matcher !== "*" && !new RegExp(`^(?:${matcher})$`).test(toolName))) {
    return { decision: "allow", reason: "no hook" };
  } else {
    const result = spawnSync("sh", ["-c", hookCommand], { input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: session, tool_name: toolName, tool_input: input, tool_use_id: `u${toolCounter}` }), encoding: "utf8", env: process.env });
    const answer = ((): { hookSpecificOutput?: { permissionDecision: "allow" | "deny"; permissionDecisionReason: string } } | undefined => {
      try {
        return JSON.parse(result.stdout) as { hookSpecificOutput?: { permissionDecision: "allow" | "deny"; permissionDecisionReason: string } };
      } catch {
        return undefined;
      }
    })();
    if (result.status === 2) {
      return { decision: "deny", reason: result.stderr.trim() };
    } else if (result.status !== 0 || answer?.hookSpecificOutput === undefined) {
      // the hook failed: the tool goes ahead unless its failure blocks
      return preToolUse?.hooks[0]?.onFailure === "block" ? { decision: "deny", reason: "hook failed" } : { decision: "allow", reason: "hook failed" };
    } else {
      return { decision: answer.hookSpecificOutput.permissionDecision, reason: answer.hookSpecificOutput.permissionDecisionReason };
    }
  }
}

let mcp: ChildProcess | undefined;
let mcpBuffer = "";
const mcpWaiters = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
let mcpCounter = 0;

function mcpCall(method: string, params: unknown): Promise<{ result?: unknown; error?: unknown }> {
  if (mcp === undefined && mcpServer !== undefined) {
    mcp = spawn(mcpServer.command, mcpServer.args, { stdio: ["pipe", "pipe", "inherit"], env: process.env });
    mcp.stdout?.on("data", (chunk: Buffer) => {
      mcpBuffer += String(chunk);
      let newline = mcpBuffer.indexOf("\n");
      while (newline >= 0) {
        const message = JSON.parse(mcpBuffer.slice(0, newline)) as { id: number; result?: unknown; error?: unknown };
        mcpBuffer = mcpBuffer.slice(newline + 1);
        mcpWaiters.get(message.id)?.(message);
        newline = mcpBuffer.indexOf("\n");
      }
    });
  } else {
    // running already
  }
  mcpCounter += 1;
  const id = mcpCounter;
  return new Promise((resolve) => {
    mcpWaiters.set(id, resolve);
    mcp?.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

async function play(steps: Step[]): Promise<void> {
  interrupted = false;
  playing = true;
  let lastText = "";
  const denials: { tool_name: string; tool_use_id: string }[] = [];
  for (const step of steps) {
    if (interrupted) {
      break;
    } else if ("text" in step) {
      lastText = step.text;
      out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "text", text: step.text }] } });
    } else if ("edit" in step) {
      toolCounter += 1;
      const name = step.edit.content !== undefined ? "Write" : "Edit";
      out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "tool_use", id: `u${toolCounter}`, name, input: step.edit }] } });
      const { decision, reason } = hook(name, step.edit);
      if (decision === "allow") {
        writeFileSync(step.edit.file_path, step.edit.content ?? step.edit.new_string ?? "");
        out({ type: "user", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "tool_result", tool_use_id: `u${toolCounter}`, content: "ok" }] } });
      } else {
        denials.push({ tool_name: name, tool_use_id: `u${toolCounter}` });
        lastText = `denied: ${reason}`;
        out({ type: "user", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "tool_result", tool_use_id: `u${toolCounter}`, content: reason, is_error: true }] } });
        out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "text", text: lastText }] } });
      }
    } else if ("mcp" in step) {
      toolCounter += 1;
      out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "tool_use", id: `u${toolCounter}`, name: `mcp__harness__${step.mcp.name}`, input: step.mcp.arguments }] } });
      await mcpCall("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "1" } });
      const list = (await mcpCall("tools/list", {})).result as { tools: { name: string }[] };
      writeFileSync(`${process.env.HARNESS_FAKE_CLAUDE_LOG ?? "/dev/null"}.tools`, JSON.stringify(list.tools.map((tool) => tool.name)));
      const called = (await mcpCall("tools/call", { name: step.mcp.name, arguments: step.mcp.arguments })).result as { content: { text: string }[] };
      lastText = `mcp: ${called.content.map((block) => block.text).join("")}`;
      out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "text", text: lastText }] } });
    } else if ("limit" in step) {
      out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: "five_hour" } });
      out({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 300, retry_delay_ms: 3_600_000, error: "rate_limit", session_id: session });
      const until = step.limit === true ? undefined : step.limit.until;
      // the limit resets when the test says so (its file), or never
      while (!interrupted && (until === undefined || !existsSync(until))) {
        await sleep(until === undefined ? 60_000 : 20);
      }
    } else if ("awaitInput" in step) {
      if (steered.length === 0) {
        await new Promise<void>((resolve) => {
          inputCame = resolve;
          wake = resolve;
        });
      } else {
        // it came already
      }
    } else if ("raw" in step) {
      for (const line of step.raw) {
        out({ ...line, session_id: session });
      }
    } else if ("task" in step) {
      toolCounter += 1;
      out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "tool_use", id: `u${toolCounter}`, name: "Bash", input: { command: step.task.command, run_in_background: true } }] } });
      out({ type: "system", subtype: "task_started", task_id: step.task.id, tool_use_id: `u${toolCounter}`, task_type: "local_bash", session_id: session });
      tasks.add(step.task.id);
    } else {
      await sleep(step.sleep);
    }
  }
  if (steered.length > 0 && !interrupted) {
    // the messages taken within the run: its final text answers them
    lastText = `${lastText}\n\nsteered: ${steered.splice(0).join("; ")}`;
    out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "text", text: lastText }] } });
  } else {
    // nothing came during the run
  }
  playing = false;
  out(
    interrupted
      ? { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, session_id: session, permission_denials: denials }
      : { type: "result", subtype: "success", is_error: false, result: lastText, num_turns: steps.length, total_cost_usd: 0.01, session_id: session, permission_denials: denials },
  );
}

/** The text of a user message Claude received (a string, or text blocks). */
function inputText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  } else if (Array.isArray(content)) {
    return (content as { type?: string; text?: string }[]).map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("");
  } else {
    return "";
  }
}

let buffer = "";
process.stdin.on("data", (chunk: Buffer) => {
  buffer += String(chunk);
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const message = JSON.parse(buffer.slice(0, newline)) as { type: string; message?: { content?: unknown }; request?: { subtype: string; task_id?: string }; request_id?: string };
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\n");
    if (message.type === "user") {
      if (log !== undefined) {
        appendFileSync(`${log}.inputs`, `${JSON.stringify(inputText(message.message?.content))}\n`);
      } else {
        // not logged
      }
      if (!initialized) {
        initialized = true;
        out({ type: "system", subtype: "init", session_id: session, model: "claude-opus-5-5", apiKeySource: state.keySource ?? "none", capabilities: ["interrupt_receipt_v1"], claude_code_version: "2.1.303" });
      } else {
        // initialized at the first message
      }
      if (playing) {
        steered.push(inputText(message.message?.content));
        inputCame?.();
        inputCame = undefined;
      } else {
        const steps = runs[runIndex] ?? [{ text: "(no scripted run)" }];
        runIndex += 1;
        void play(steps);
      }
    } else if (message.type === "control_request" && message.request?.subtype === "interrupt" && state.interrupt === "ignore") {
      // no answer: only a signal ends it
    } else if (message.type === "control_request" && message.request?.subtype === "interrupt") {
      interrupted = true;
      steered.length = 0;
      wake?.();
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id } });
    } else if (message.type === "control_request" && message.request?.subtype === "stop_task" && message.request.task_id !== undefined) {
      tasks.delete(message.request.task_id);
      out({ type: "system", subtype: "task_notification", task_id: message.request.task_id, status: "killed", session_id: session });
      out({ type: "control_response", response: { subtype: "success", request_id: message.request_id } });
    } else {
      // ignored
    }
  }
});
process.stdin.on("end", () => {
  mcp?.kill();
  process.exit(0);
});
