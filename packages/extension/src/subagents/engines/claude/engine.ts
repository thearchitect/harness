// The `claude` engine (plan 12.4–12.8): the user's own Claude Code in headless stream-json mode,
// under harness's rules — its file changes pass harness's authorization (the PreToolUse hook through
// the bridge), harness's tools reach it over MCP (run in the calling tool's context), its limit
// waits become a choice for the operator, its background commands are mirrored into the session's
// tasks. Messages (the instruction with its plan, follow-ups, the operator's steering) go to its stdin; it stops with
// stop_task and interrupt control requests, or SIGTERM to its process group.
//
// One process per Claude session: a continued session whose process still lives (it waits for its
// background tasks) is the same process, bound to the new call; none outlives the agent.

import type { ExtensionContext, ExtensionToolContext, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { spawn as spawnProcess, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ClaudeInput } from "#protocol/claude.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { LineDecoder } from "#protocol/framing.ts";
import type { RunMode, TaskInfo } from "#protocol/state.ts";
import { createAuthorizer, scratchWorkspaceRoot, type Authorize } from "../../../core/authorize.ts";
import { CLAUDE_NATIVE_TOOLS, claudeSystemPrompt, HARNESS_SRC } from "../../../core/prompt.ts";
import type { ClaudeTranscripts, LaneBinding } from "./transcripts.ts";
import type { Interactions } from "../../../host.ts";
import type { MirroredSource } from "../../../supervisor/supervisor.ts";
import type { SubagentEngine, SubagentEvent, SubagentSession, SubagentStart } from "../../engine.ts";
import { toolAllowed } from "../../registry.ts";
import { Bridge, type McpTool, type ToolOutcome } from "./bridge.ts";
import { claudeArgs, claudeEnv, preflight as checkClaude, type Preflight } from "./launch.ts";
import { decide } from "./policy.ts";
import { ClaudeStream } from "./stream.ts";

/** SIGKILL this long after SIGTERM; an interrupt without an answer falls back to SIGTERM after this long. */
export const STOP_GRACE_MS = 5_000;

export type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export type ClaudeEngineDeps = {
  interactions: Interactions;
  /** Where the bridge's socket goes (~/.harness/run). */
  runDir: string;
  /** Mirrors Claude's background tasks into the session's tasks. */
  mirror(task: TaskInfo, source: MirroredSource): void;
  /** The claude executable (default `claude` on PATH; HARNESS_CLAUDE overrides it). */
  command?: string;
  /** How Claude runs the bridge (default: this process's node on cli/src/claude-bridge.ts). */
  bridge?: string[];
  /** The calling agent's system prompt options of its current run (its project context, skills, tool guidelines, sections). */
  promptRun: () => NormalizedBuildSystemPromptOptions | undefined;
  /** Where each subagent's stream and the messages sent to it are kept and shown as a transcript. */
  transcripts: ClaudeTranscripts;
  /** Time of the stop's grace periods (default: the system's). */
  clock?: Clock;
  /** Starts Claude's process (default: node's spawn). */
  spawn?: Spawn;
  /** The checks before a start (default: launch.ts's). */
  preflight?: (command: string) => Promise<Preflight>;
};

function isToolContext(ctx: ExtensionContext): ctx is ExtensionToolContext {
  return typeof (ctx as Partial<ExtensionToolContext>).executeTool === "function";
}

/** The call a Claude process works for: its context runs the gate and harness's tools. */
type Binding = { start: SubagentStart; ctx: ExtensionToolContext; authorize: Authorize; allowed: ExtensionToolContext["tools"] };

/** Process groups of live Claude processes of this agent: killed when the agent's process exits however it exits. */
const groups = new Set<ChildProcess>();
let exitHooked = false;

function hookExit(): void {
  if (!exitHooked) {
    exitHooked = true;
    process.once("exit", () => {
      for (const child of groups) {
        signalGroup(child, "SIGKILL");
      }
    });
  } else {
    // hooked by an earlier start
  }
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // the group is gone
  }
}

class ClaudeSubagent implements SubagentSession {
  readonly engine = "claude" as const;
  readonly info: SubagentSession["info"];
  /** The mode its system prompt was written for. */
  readonly mode: RunMode;
  private binding: Binding;
  private readonly process: ChildProcess;
  private readonly bridge: Bridge;
  private readonly stream = new ClaudeStream();
  private readonly listeners = new Set<(event: SubagentEvent) => void>();
  private readonly tasks = new Map<string, TaskInfo>();
  private readonly outputs = new Map<string, string>();
  private readonly deps: ClaudeEngineDeps;
  private readonly clock: Clock;
  private readonly exit: Promise<void>;
  private stopping = false;
  private exited = false;
  private resultPending = false;
  /** Its caller is done with it: it ends once its background tasks have. */
  private detached = false;
  private stderr = "";
  private limitDialog: AbortController | undefined;
  private requestCounter = 0;
  /** The foreground run in flight: its entries go into its caller's transcript until its result. */
  private lane: LaneBinding | undefined;

  constructor(process: ChildProcess, bridge: Bridge, session: string, deps: ClaudeEngineDeps, binding: Binding) {
    this.binding = binding;
    this.mode = binding.start.mode;
    this.process = process;
    this.bridge = bridge;
    this.deps = deps;
    this.clock = deps.clock ?? systemClock;
    this.info = { session, running: true };
    groups.add(process);
    const decoder = new LineDecoder();
    process.stdout?.on("data", (chunk: Buffer) => {
      for (const line of decoder.push(chunk)) {
        this.transcribe(line);
        for (const event of this.stream.push(line)) {
          this.receive(event);
        }
      }
    });
    process.stderr?.on("data", (chunk: Buffer) => {
      this.stderr = `${this.stderr}${String(chunk)}`.slice(-4000);
    });
    this.exit = new Promise((resolve) => {
      process.on("exit", (code, signal) => {
        this.exited = true;
        this.info.running = false;
        groups.delete(process);
        this.lane = undefined;
        this.bridge.close();
        this.limitDialog?.abort();
        // its background tasks ended with it
        for (const task of this.tasks.values()) {
          if (task.endedAt === undefined) {
            this.mirror({ kind: "task", id: task.id, state: "stopped" });
          } else {
            // ended before
          }
        }
        if (this.resultPending) {
          this.resultPending = false;
          const stopped = this.stopping || signal !== null;
          this.emit({ kind: "result", outcome: stopped ? "stopped" : "failed", text: "", ...(stopped ? {} : { error: `Claude Code exited (${code ?? signal}): ${this.stderr.trim().split("\n").at(-1) ?? ""}` }) });
        } else {
          // it ended between runs
        }
        resolve();
      });
    });
  }

  /** The call it works for now: harness's tools, the gate and its comments, the tasks' owner and notify. */
  get bound(): Binding {
    return this.binding;
  }

  /** A continued session's process works for the new call (its caller attached again). */
  rebind(binding: Binding): void {
    this.binding = binding;
    this.detached = false;
  }

  /** A line of Claude's stream into the subagent's transcript (malformed lines are left out). */
  private transcribe(line: string): void {
    try {
      this.deps.transcripts.record(this.info.session, JSON.parse(line) as { type: string }, line, this.lane);
    } catch {
      // not a JSON line: Claude's stream has nothing else, the stream reader ignores it too
    }
  }

  private emit(event: SubagentEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private receive(event: SubagentEvent): void {
    switch (event.kind) {
      case "init":
        if (this.stream.apiKeySource !== undefined && this.stream.apiKeySource !== "none") {
          // harness runs Claude only on the user's subscription
          this.emit({ kind: "result", outcome: "failed", text: "", error: `Claude Code uses an API key (${this.stream.apiKeySource}), not your Claude subscription: remove it from its configuration` });
          this.resultPending = false;
          this.terminate();
          return;
        } else {
          break;
        }
      case "rate_limit_wait":
        void this.askAboutLimit(event.window, event.resetsAt);
        break;
      case "rate_limit_over":
        this.limitDialog?.abort();
        this.limitDialog = undefined;
        break;
      case "task":
        this.mirror(event);
        break;
      case "result":
        this.resultPending = false;
        this.stopping = false;
        this.lane = undefined; // its result line was its lane's last
        break;
      default:
        break; // passed on as is
    }
    this.emit(event);
  }

  private mirror(event: Extract<SubagentEvent, { kind: "task" }>): void {
    const previous = this.tasks.get(event.id);
    const now = this.clock.now();
    const start = this.binding.start;
    const info: TaskInfo = {
      id: event.id,
      source: "claude",
      command: event.command ?? previous?.command ?? event.id,
      cwd: start.cwd,
      state: event.state,
      startedAt: previous?.startedAt ?? now,
      ...(event.state !== "running" ? { endedAt: previous?.endedAt ?? now } : {}),
      outputBytes: 0,
      notify: start.profile.notify,
      owner: this.info.session,
      ...((event.toolUseId ?? previous?.toolUseId) !== undefined ? { toolUseId: event.toolUseId ?? previous?.toolUseId } : {}),
    };
    this.tasks.set(event.id, info);
    if (event.outputFile !== undefined) {
      this.outputs.set(event.id, event.outputFile);
    } else {
      // no output file yet
    }
    this.deps.mirror(info, { stop: (id) => void this.stopTask(id), outputFile: (id) => this.outputs.get(id) });
    if (this.detached && !this.liveTasks()) {
      void this.close(); // its last task ended after its caller was done with it
    } else {
      // its caller follows it, or tasks still run
    }
  }

  /** Claude waits for its subscription limit: the operator chooses; the dialog closes when the wait ends. */
  private async askAboutLimit(window: string, resetsAt: number | undefined): Promise<void> {
    this.limitDialog?.abort();
    const controller = new AbortController();
    this.limitDialog = controller;
    const start = this.binding.start;
    const at = resetsAt !== undefined ? new Date(resetsAt).toLocaleString() : "later";
    const answer = await this.deps.interactions.ask(
      "choice",
      {
        title: `Claude (${start.profile.name}) waits for its ${window.replace(/_/g, " ")} limit to reset at ${at}`,
        options: [
          { id: "wait", title: "Wait" },
          { id: "continue", title: "Stop Claude, continue in harness" },
          { id: "stop", title: "Stop Claude and the run" },
        ],
      },
      { signal: controller.signal, toolCallId: start.toolCallId },
    );
    if (answer === undefined || "cancelled" in answer || answer.id === "wait") {
      return; // waits on, or the wait ended by itself
    } else if (answer.id === "continue") {
      this.emit({ kind: "operator", text: "stop Claude and continue in harness (Claude waited for its limit)" });
      await this.interrupt();
    } else {
      await this.interrupt();
      start.ctx.abort();
    }
  }

  private write(input: ClaudeInput): void {
    if (!this.exited && this.process.stdin !== null && !this.process.stdin.destroyed) {
      this.process.stdin.write(`${JSON.stringify(input)}\n`);
    } else {
      throw new Error("Claude Code has exited");
    }
  }

  private control(request: { subtype: "interrupt" } | { subtype: "stop_task"; task_id: string }): void {
    this.requestCounter += 1;
    this.write({ type: "control_request", request_id: `harness-${this.requestCounter}`, request });
  }

  /** SIGTERM to its process group; SIGKILL when it has not exited after the grace period. */
  private terminate(): void {
    signalGroup(this.process, "SIGTERM");
    const timer = this.clock.setTimeout(() => (this.exited ? undefined : signalGroup(this.process, "SIGKILL")), STOP_GRACE_MS);
    void this.exit.then(() => this.clock.clearTimeout(timer));
  }

  onEvent(listener: (event: SubagentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async send(text: string, from: "caller" | "operator", lane?: LaneBinding): Promise<void> {
    if (from === "caller") {
      this.resultPending = true;
      this.lane = lane;
    } else {
      this.emit({ kind: "operator", text }); // Claude takes it within its turn
    }
    this.write({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null, session_id: this.info.session });
    this.deps.transcripts.record(this.info.session, { type: "harness_input", from, text }, undefined, this.lane);
  }

  async interrupt(): Promise<void> {
    if (this.exited) {
      return;
    } else {
      this.stopping = true;
      for (const task of this.tasks.values()) {
        if (task.endedAt === undefined) {
          await this.stopTask(task.id);
        } else {
          // ended
        }
      }
      if (this.stream.capabilities.has("interrupt_receipt_v1")) {
        this.control({ subtype: "interrupt" });
        // without an answer, the process group
        const timer = this.clock.setTimeout(() => (this.resultPending && !this.exited ? this.terminate() : undefined), STOP_GRACE_MS);
        void this.exit.then(() => this.clock.clearTimeout(timer));
      } else {
        this.terminate();
      }
    }
  }

  async stopTask(id: string): Promise<void> {
    if (!this.exited) {
      this.control({ subtype: "stop_task", task_id: id });
    } else {
      // nothing runs any more
    }
  }

  private liveTasks(): boolean {
    return [...this.tasks.values()].some((task) => task.endedAt === undefined);
  }

  /** Keeps Claude while its background tasks run; ends it when they are done. */
  async detach(): Promise<void> {
    this.detached = true;
    if (this.liveTasks()) {
      return; // the last task's end closes it (mirror)
    } else {
      await this.close();
    }
  }

  /** Ends the process: stdin closed, SIGTERM to its group, SIGKILL after the grace period; resolves when it has exited. */
  async close(): Promise<void> {
    if (!this.exited) {
      this.stopping = true;
      this.process.stdin?.end();
      this.terminate();
      await this.exit;
    } else {
      // gone already
    }
  }

  async lastText(): Promise<string> {
    return "";
  }
}

/**
 * A harness tool as Claude's MCP tool: harness's own tools load upfront (the prompt's rules name
 * them, a search for them would cost Claude a step); the tools of harness's MCP servers
 * (`mcp__<server>__<tool>`) stay behind Claude's tool search.
 */
export function mcpTool(tool: { name: string; description: string; parameters: unknown }): McpTool {
  return { name: tool.name, description: tool.description, inputSchema: tool.parameters, ...(tool.name.startsWith("mcp__") ? {} : { _meta: { "anthropic/alwaysLoad": true } }) };
}

export type ClaudeEngine = SubagentEngine & {
  /** Live Claude processes by session (tests: how many there are). */
  readonly alive: ReadonlyMap<string, SubagentSession>;
};

export function claudeEngine(deps: ClaudeEngineDeps): ClaudeEngine {
  const alive = new Map<string, ClaudeSubagent>();
  const spawn = deps.spawn ?? spawnProcess;
  const preflight = deps.preflight ?? checkClaude;

  const bind = (start: SubagentStart, ctx: ExtensionToolContext): Binding => {
    const authorize = createAuthorizer({ interactions: deps.interactions, mode: () => start.mode, madness: () => start.madness, steer: () => undefined, by: start.profile.name });
    const launch = { tools: start.profile.tools, subagents: [], depth: 0 };
    // harness's tools for Claude: the profile's, never ctx_*, subagent or the ones Claude has natively
    const allowed = ctx.tools.filter((tool) => tool.name !== "subagent" && !(tool.name in CLAUDE_NATIVE_TOOLS) && toolAllowed(tool.name, launch, 0));
    return { start, ctx, authorize, allowed };
  };

  const launch = async (binding: Binding, run: NormalizedBuildSystemPromptOptions, command: string): Promise<ClaudeSubagent> => {
    const { start, ctx } = binding;
    let session: ClaudeSubagent | undefined;
    const current = (): Binding => session?.bound ?? binding;
    const bridge = await Bridge.open(deps.runDir, {
      decide: (input) => {
        const bound = current();
        return decide(input, {
          authorize: bound.authorize,
          ctx: bound.ctx,
          toolCallId: bound.start.toolCallId,
          profile: bound.start.profile.name,
          stop: () => {
            void session?.interrupt();
            bound.ctx.abort();
          },
          comment: (text) => void session?.send(`The operator approved your change with a comment: ${text}`, "operator"),
        });
      },
      tools: (): McpTool[] => current().allowed.map(mcpTool),
      callTool: async (name, args): Promise<ToolOutcome> => {
        const bound = current();
        if (!bound.allowed.some((tool) => tool.name === name)) {
          return { content: [{ type: "text", text: `${name} is not available to ${bound.start.profile.name}` }], isError: true };
        } else {
          const outcome = await bound.ctx.executeTool(name, args);
          return { content: outcome.result.content.map((block) => (block.type === "text" ? { type: "text", text: block.text } : { type: "image", data: block.data, mimeType: block.mimeType })), isError: outcome.isError };
        }
      },
    });
    const sessionId = start.resume?.session ?? randomUUID();
    const workspace = await scratchWorkspaceRoot(ctx);
    const tools = binding.allowed.map((tool) => ({ name: tool.name, guidelines: run.toolGuidelines[tool.name] ?? [] }));
    const args = claudeArgs({
      sessionId,
      resume: start.resume !== undefined,
      model: start.profile.model,
      bridge: deps.bridge ?? [process.execPath, join(HARNESS_SRC, "packages", "cli", "src", "claude-bridge.ts")],
      workspace,
      systemPrompt: claudeSystemPrompt({ workspaceRoot: workspace, role: start.profile.role, mode: start.mode, run, tools }),
    });
    hookExit();
    const child = spawn(command, args, { cwd: start.cwd, env: claudeEnv(process.env, { socket: bridge.socket, token: bridge.token }), detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const created = new ClaudeSubagent(child, bridge, sessionId, deps, binding);
    session = created;
    alive.set(sessionId, created);
    child.on("exit", () => (alive.get(sessionId) === created ? alive.delete(sessionId) : undefined));
    return created;
  };

  return {
    alive,

    async start(start: SubagentStart): Promise<SubagentSession> {
      const ctx = start.ctx;
      const command = deps.command ?? process.env.HARNESS_CLAUDE ?? "claude";
      const run = deps.promptRun();
      const existing = start.resume !== undefined ? alive.get(start.resume.session) : undefined;
      if (!isToolContext(ctx)) {
        throw new Error("the claude engine runs inside a tool call");
      } else if (run === undefined) {
        throw new Error("the claude engine starts within a run of the calling agent (its prompt options are unknown)");
      } else if (existing !== undefined && existing.mode === start.mode) {
        // its process still lives (its background tasks run): the same process for the new call
        existing.rebind(bind(start, ctx));
        return existing;
      } else {
        if (existing !== undefined) {
          await existing.close(); // its prompt holds another mode: a new process resumes the session
        } else {
          // no live process of this session
        }
        const ready = await preflight(command);
        if (!ready.ok) {
          throw new Error(`${start.profile.name} is unavailable: ${ready.message}`);
        } else {
          return launch(bind(start, ctx), run, command);
        }
      }
    },

    async closeAll(): Promise<void> {
      await Promise.all([...alive.values()].map((session) => session.close()));
    },
  };
}
