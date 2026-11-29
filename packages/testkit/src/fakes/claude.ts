// A fake `claude` for tests of the claude-code provider: the same command line, stream-json in and
// out with partial messages, harness's MCP server from its flags (tools/list at its start and again
// on list_changed; tools/call with the tool use id in `_meta`, as Claude Code 2.1.303 sends it), the
// interrupt control request. Its behavior is a script (HARNESS_FAKE_CLAUDE_SCRIPT: a JSON array of
// runs, one per message it receives while idle; each run an array of steps). Every start is logged
// to HARNESS_FAKE_CLAUDE_LOG (argv, environment, pid), every message it receives to
// `${log}.inputs`, the tools it was given to `${log}.tools`, each tool result to `${log}.results`,
// its end by a signal to `${log}.exits`. As the real one: a message that comes while a run plays is
// taken within that run (its final text answers it, one result).
//
// Steps: { text?, thinking?, tools?: [{ name, arguments }] } (one message of the model: with tools,
// it waits for their results through MCP, then the run goes on) · { limit: true | { until: path } }
// (waits for its limit until interrupted, or until that file exists) · { awaitInput: true } (waits
// for a message within the run) · { error: text } (the run fails with that API error) · { sleep: ms }.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

type Message = { text?: string; thinking?: string; tools?: { name: string; arguments: Record<string, unknown> }[] };
type Step = Message | { limit: true | { until: string } } | { awaitInput: true } | { error: string } | { sleep: number };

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

const log = process.env.HARNESS_FAKE_CLAUDE_LOG ?? "/dev/null";
appendFileSync(log, `${JSON.stringify({ argv, env: process.env, pid: process.pid })}\n`);
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => {
    appendFileSync(`${log}.exits`, `${JSON.stringify({ pid: process.pid, signal })}\n`);
    mcp?.kill();
    process.exit(128 + (signal === "SIGTERM" ? 15 : signal === "SIGINT" ? 2 : 1));
  });
}

const resumed = flag("--resume");
const session = resumed !== undefined && argv.includes("--fork-session") ? randomUUID() : (flag("--session-id") ?? resumed ?? "fake-session");
const model = flag("--model") ?? "claude-opus-5-5";
const mcpServer = (JSON.parse(flag("--mcp-config") ?? "{}") as { mcpServers?: Record<string, { command: string; args: string[] }> }).mcpServers?.harness;
const runs = JSON.parse(readFileSync(process.env.HARNESS_FAKE_CLAUDE_SCRIPT ?? "/dev/null", "utf8") || "[]") as Step[][];
/** The runs it played: a resumed or forked session goes on from where the script stands (`${log}.played`). */
let runIndex = ((): number => {
  try {
    return Number(readFileSync(`${log}.played`, "utf8")) || 0;
  } catch {
    return 0;
  }
})();
let initialized = false;
let interrupted = false;
let playing = false;
const steered: string[] = [];
let inputCame: (() => void) | undefined;
let wake: (() => void) | undefined;
let toolCounter = 0;
let messageCounter = 0;

let mcp: ChildProcess | undefined;
let mcpBuffer = "";
const mcpWaiters = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
let mcpCounter = 0;

function startMcp(): void {
  if (mcpServer !== undefined) {
    mcp = spawn(mcpServer.command, mcpServer.args, { stdio: ["pipe", "pipe", "inherit"], env: process.env });
    mcp.stdout?.on("data", (chunk: Buffer) => {
      mcpBuffer += String(chunk);
      let newline = mcpBuffer.indexOf("\n");
      while (newline >= 0) {
        const message = JSON.parse(mcpBuffer.slice(0, newline)) as { id?: number; method?: string; result?: unknown; error?: unknown };
        mcpBuffer = mcpBuffer.slice(newline + 1);
        if (message.id !== undefined) {
          mcpWaiters.get(message.id)?.(message);
        } else if (message.method === "notifications/tools/list_changed") {
          void listTools();
        } else {
          // another notification
        }
        newline = mcpBuffer.indexOf("\n");
      }
    });
  } else {
    // no MCP server given
  }
}

function mcpCall(method: string, params: unknown): Promise<{ result?: unknown; error?: unknown }> {
  mcpCounter += 1;
  const id = mcpCounter;
  return new Promise((resolve) => {
    mcpWaiters.set(id, resolve);
    mcp?.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

async function listTools(): Promise<void> {
  const list = (await mcpCall("tools/list", {})).result as { tools: { name: string; _meta?: Record<string, unknown> }[] };
  writeFileSync(`${log}.tools`, JSON.stringify(list.tools.map((tool) => ({ name: tool.name, meta: tool._meta ?? {} }))));
}

const ready = ((): Promise<void> => {
  startMcp();
  return mcp !== undefined
    ? mcpCall("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "1" } }).then(() => listTools())
    : Promise.resolve();
})();

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

function stream(event: object): void {
  out({ type: "stream_event", event, parent_tool_use_id: null, session_id: session });
}

/** One message of the model, streamed in pieces; with tools, their results through MCP. */
async function message(step: Message, last: boolean): Promise<string> {
  messageCounter += 1;
  const tail = last && steered.length > 0 ? `\n\nsteered: ${steered.splice(0).join("; ")}` : "";
  const text = step.text !== undefined || tail !== "" ? `${step.text ?? ""}${tail}` : undefined;
  const tools = (step.tools ?? []).map((tool) => {
    toolCounter += 1;
    return { ...tool, id: `toolu_${toolCounter}` };
  });
  stream({ type: "message_start", message: { id: `msg_${messageCounter}`, model, usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, output_tokens: 1 } } });
  let index = 0;
  if (step.thinking !== undefined) {
    stream({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } });
    stream({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: step.thinking } });
    stream({ type: "content_block_stop", index });
    index += 1;
  } else {
    // no thinking
  }
  if (text !== undefined) {
    const half = Math.floor(text.length / 2);
    stream({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
    stream({ type: "content_block_delta", index, delta: { type: "text_delta", text: text.slice(0, half) } });
    stream({ type: "content_block_delta", index, delta: { type: "text_delta", text: text.slice(half) } });
    stream({ type: "content_block_stop", index });
    out({ type: "assistant", parent_tool_use_id: null, session_id: session, message: { id: `msg_${messageCounter}`, content: [{ type: "text", text }] } });
    index += 1;
  } else {
    // tool calls only
  }
  for (const tool of tools) {
    const json = JSON.stringify(tool.arguments);
    const half = Math.floor(json.length / 2);
    stream({ type: "content_block_start", index, content_block: { type: "tool_use", id: tool.id, name: `mcp__harness__${tool.name}`, input: {} } });
    stream({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(0, half) } });
    stream({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(half) } });
    stream({ type: "content_block_stop", index });
    index += 1;
  }
  stream({ type: "message_delta", delta: { stop_reason: tools.length > 0 ? "tool_use" : "end_turn" }, usage: { output_tokens: 20 } });
  stream({ type: "message_stop" });
  for (const tool of tools) {
    if (interrupted) {
      break;
    } else {
      const called = await Promise.race([
        mcpCall("tools/call", { name: tool.name, arguments: tool.arguments, _meta: { "claudecode/toolUseId": tool.id } }),
        new Promise<undefined>((resolve) => (wake = () => resolve(undefined))),
      ]);
      const result = called?.result as { content: { type: string; text?: string }[]; isError?: boolean } | undefined;
      appendFileSync(`${log}.results`, `${JSON.stringify({ id: tool.id, name: tool.name, result })}\n`);
      out({ type: "user", parent_tool_use_id: null, session_id: session, message: { content: [{ type: "tool_result", tool_use_id: tool.id, content: result?.content ?? [], is_error: result?.isError === true }] } });
    }
  }
  return text ?? "";
}

async function play(steps: Step[]): Promise<void> {
  interrupted = false;
  playing = true;
  let lastText = "";
  let failed: string | undefined;
  await ready;
  for (const [index, step] of steps.entries()) {
    if (interrupted || failed !== undefined) {
      break;
    } else if ("limit" in step) {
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
    } else if ("error" in step) {
      failed = step.error;
    } else if ("sleep" in step) {
      await sleep(step.sleep);
    } else {
      lastText = await message(step, !steps.slice(index + 1).some((later) => "text" in later || "tools" in later || "thinking" in later));
    }
  }
  playing = false;
  out(
    interrupted
      ? { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, session_id: session }
      : failed !== undefined
        ? { type: "result", subtype: "error_during_execution", is_error: true, api_error: failed, num_turns: 1, session_id: session }
        : { type: "result", subtype: "success", is_error: false, result: lastText, num_turns: steps.length, total_cost_usd: 0.01, session_id: session },
  );
}

/** The text of a user message Claude received (text blocks; images as their type). */
function inputText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  } else if (Array.isArray(content)) {
    return (content as { type?: string; text?: string }[]).map((block) => (block.type === "text" ? (block.text ?? "") : `[${block.type ?? "?"}]`)).join("\n");
  } else {
    return "";
  }
}

let buffer = "";
process.stdin.on("data", (chunk: Buffer) => {
  buffer += String(chunk);
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const input = JSON.parse(buffer.slice(0, newline)) as { type: string; message?: { content?: unknown }; request?: { subtype: string }; request_id?: string };
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\n");
    if (input.type === "user") {
      appendFileSync(`${log}.inputs`, `${JSON.stringify(inputText(input.message?.content))}\n`);
      if (!initialized) {
        initialized = true;
        out({ type: "system", subtype: "init", session_id: session, model, apiKeySource: state.keySource ?? "none", capabilities: ["interrupt_receipt_v1"], claude_code_version: "2.1.303", tools: [] });
      } else {
        // initialized at the first message
      }
      if (playing) {
        steered.push(inputText(input.message?.content));
        inputCame?.();
        inputCame = undefined;
      } else {
        const steps = runs[runIndex] ?? [{ text: "(no scripted run)" }];
        runIndex += 1;
        writeFileSync(`${log}.played`, String(runIndex));
        void play(steps);
      }
    } else if (input.type === "control_request" && input.request?.subtype === "interrupt" && state.interrupt === "ignore") {
      // no answer: only a signal ends it
    } else if (input.type === "control_request" && input.request?.subtype === "interrupt") {
      interrupted = true;
      steered.length = 0;
      wake?.();
      out({ type: "control_response", response: { subtype: "success", request_id: input.request_id } });
    } else {
      // ignored
    }
  }
});
process.stdin.on("end", () => {
  mcp?.kill();
  process.exit(0);
});
