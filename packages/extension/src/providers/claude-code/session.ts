// One Claude Code session as the model of a pi session. Each request of pi's loop is one message of
// Claude: the context's new messages go to Claude (tool results answer its MCP calls, which wait
// for pi to run the tools; user messages go to its input), and Claude's next message streams back
// as pi's events, its tool calls left to pi. While the context continues the conversation Claude
// has (by the messages' fingerprints), the same process and session go on. A context that leaves it
// (magic-context's changes, another branch, a request again after a failed one) cuts Claude's
// session back to the end of its last turn the context still has (a fork: `--resume-session-at`)
// and gives it the rest; a context with nothing of it (another model before) starts a new Claude
// session with that context as text. A change of model, effort or system prompt starts the process
// again on the same session (`--resume`), as does the first request after it was stopped for
// being idle. A request that comes while a turn runs (another caller of the session's model) gets a
// Claude session of its own, closed after it.

import { randomUUID } from "node:crypto";
import {
  calculateCost,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  parseStreamingJson,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type StopReason,
  type ToolCall,
  type ToolResultMessage,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import type { ClaudeInputContent, ClaudeOutput, ClaudeStreamEvent, ClaudeUsage } from "#protocol/claude.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { Interactions } from "../../host.ts";
import { Bridge, type McpTool, type ToolOutcome } from "../../claude/bridge.ts";
import { claudeArgs, claudeCommand, claudeEnv, MCP_PREFIX, preflight as checkClaude, type LaunchSession, type Preflight } from "../../claude/launch.ts";
import { ClaudeProcess, type Spawn } from "../../claude/process.ts";
import { claudeSystemPrompt, digest, fingerprint, inputContent, mcpContent, reseedInput, type ClaudeCodePayload, type SyncPoint } from "./conversation.ts";

/** A wait for the subscription's limit this long or longer asks the operator. */
const LIMIT_DIALOG_MS = 60_000;

/** A Claude process without a turn or a tool call for this long stops; the next request resumes its session. */
export const IDLE_STOP_MS = 5 * 60_000;

/** How Claude refuses a cut that would drop more than the turn it names: the process exits. */
const REFUSED_CUT = "Resume rejected by --resume-drops-turn";

export type ClaudeCodeDeps = {
  /** Where the bridge's socket goes (~/.harness/run). */
  runDir: string;
  /** How Claude runs the bridge: argv without its `mcp`. */
  bridge: string[];
  cwd: () => string;
  interactions: Interactions;
  /** The last point the session's branch recorded (an agent that starts again resumes from it). */
  recorded: () => SyncPoint | undefined;
  clock?: Clock;
  spawn?: Spawn;
  preflight?: (command: string) => Promise<Preflight>;
  env?: Record<string, string | undefined>;
};

type Launch = { key: string; model: string; effort: string | undefined; thinking: boolean; systemPrompt: string };

/**
 * Where Claude's session can be cut back to: the end of one of its turns — how many messages of
 * the context Claude had then, its last entry, and the message that started the next turn.
 */
type Checkpoint = { count: number; uuid: string; next?: string };

/** Claude's effort for pi's thinking level: the model's own mapping, else the level (minimal is low). */
function launchOf(model: Model<Api>, system: string, level: SimpleStreamOptions["reasoning"]): Launch {
  const map = model.thinkingLevelMap as Record<string, string | null | undefined> | undefined;
  const thinking = level !== undefined || map?.off === null;
  const mapped = level !== undefined ? map?.[level] : undefined;
  const effort = level === undefined ? undefined : typeof mapped === "string" ? mapped : level === "minimal" ? "low" : level;
  return { key: JSON.stringify([model.id, effort, thinking, digest([system])]), model: model.id, effort, thinking, systemPrompt: claudeSystemPrompt(system) };
}

function zeroUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

function stopReasonOf(reason: string | null | undefined, calls: boolean): Extract<StopReason, "stop" | "length" | "toolUse"> {
  if (calls || reason === "tool_use") {
    return "toolUse";
  } else if (reason === "max_tokens" || reason === "model_context_window_exceeded") {
    return "length";
  } else {
    return "stop"; // end_turn, stop_sequence, refusal, pause_turn
  }
}

/** A turn in flight: its stream, the message it builds, how Claude's content blocks map to its content. */
type Turn = {
  model: Model<Api>;
  stream: AssistantMessageEventStream;
  message: AssistantMessage;
  blocks: Map<number, { index: number; json?: string }>;
  started: boolean;
  /** Its input went to Claude: stopping it stops Claude's turn. */
  delivered: boolean;
  options: SimpleStreamOptions | undefined;
  /** Its messages and launch, for a new session when Claude refuses to cut its own back. */
  messages: Message[];
  launch: Launch | undefined;
  /** It went to a cut-back session. */
  forked: boolean;
  finish: () => void;
};

export class ClaudeCodeSession {
  private readonly deps: ClaudeCodeDeps;
  /** A session of its own for one request: closed after it. */
  private readonly ephemeral: boolean;
  private process: ClaudeProcess | undefined;
  private bridge: Bridge | undefined;
  private launch: Launch | undefined;
  /** The Claude session this one continues, once known. */
  private session: string | undefined;
  /** The fingerprints of the messages Claude has, in order; undefined: not known (a new agent). */
  private synced: string[] | undefined;
  /** The ends of Claude's turns in its session, in order; the last entry of the turn being written, its end once it ends. */
  private checkpoints: Checkpoint[] = [];
  private lastEntry: string | undefined;
  private turnEnd: number | undefined;
  /**
   * Claude's turn after its answer: pi has the answer (message_stop), Claude's session has the turn's
   * end only with its result. The next request waits for it: where it can cut back to is known then.
   */
  private settling: { done: Promise<void>; resolve: () => void } | undefined;
  private idle: unknown;
  /** Lines are read one after another, in the order they came. */
  private reading: Promise<void> = Promise.resolve();
  private tools: McpTool[] = [];
  private toolsKey = "";
  /** Claude's MCP calls waiting for pi to run the tool, and results that came before their call. */
  private readonly pending = new Map<string, (outcome: ToolOutcome) => void>();
  private readonly results = new Map<string, ToolOutcome>();
  /** Lines that came while no turn listened. */
  private readonly queue: ClaudeOutput[] = [];
  private turn: Turn | undefined;
  /** An interrupted or failed turn's rest: its lines are dropped until its result. */
  private draining = false;
  private limitDialog: AbortController | undefined;

  constructor(deps: ClaudeCodeDeps, ephemeral = false) {
    this.deps = deps;
    this.ephemeral = ephemeral;
  }

  /** A turn runs now: another request gets a session of its own. */
  get busy(): boolean {
    return this.turn !== undefined;
  }

  /** Where it stands, for the branch to record (none before its first turn). */
  syncPoint(): SyncPoint | undefined {
    return this.session !== undefined && this.synced !== undefined ? { session: this.session, count: this.synced.length, digest: digest(this.synced) } : undefined;
  }

  stream(model: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions | undefined): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: zeroUsage(), stopReason: "stop", timestamp: this.now() };
    const turn: Turn = { model, stream, message, blocks: new Map(), started: false, delivered: false, options, messages: [], launch: undefined, forked: false, finish: () => undefined };
    void this.run(turn, context).catch((error: unknown) => this.fail(turn, error instanceof Error ? error.message : String(error), false));
    return stream;
  }

  private now(): number {
    return this.clock.now();
  }

  private async run(turn: Turn, context: TranscriptContext): Promise<void> {
    const options = turn.options;
    // checked in the environment it will run in
    const env = this.deps.env ?? process.env;
    const ready = await (this.deps.preflight ?? ((command: string) => checkClaude(command, env)))(claudeCommand(env));
    if (!ready.ok) {
      throw new Error(ready.message);
    } else if (options?.signal?.aborted === true) {
      this.abort(turn);
    } else {
      const proposed: ClaudeCodePayload = { model: turn.model.id, system: getCurrentSystemPrompt(context.messages), tools: getCurrentTools(context.messages), messages: context.messages.filter((message) => message.role !== "system") };
      // a hook may refuse the request (its replacement throws on reading) or replace it
      const payload = ((await options?.onPayload?.(proposed, turn.model)) ?? proposed) as ClaudeCodePayload;
      const messages = [...payload.messages];
      const launch = launchOf(turn.model, payload.system, options?.reasoning);
      turn.messages = messages;
      turn.launch = launch;
      this.turn = turn;
      this.clock.clearTimeout(this.idle);
      turn.finish = () => {
        this.turn = undefined;
        options?.signal?.removeEventListener("abort", onAbort);
        this.armIdle();
      };
      const onAbort = (): void => this.abort(turn);
      options?.signal?.addEventListener("abort", onAbort, { once: true });

      this.setTools(payload.tools);
      // the previous turn's end in Claude's session (its result, or its process gone) before deciding where this one goes
      await this.settling?.done;
      const input = await this.prepare(messages, launch);
      if (this.turn !== turn) {
        return; // stopped while Claude started: nothing went to it
      } else {
        await options?.onResponse?.({ status: 200, headers: {} }, turn.model);
        turn.forked = input.forked;
        this.deliver(input);
        turn.delivered = true;
        this.synced = messages.map(fingerprint);
        // what came while no turn listened, before what comes now
        await this.read(async () => {
          for (const line of this.queue.splice(0)) {
            await this.route(line);
          }
        });
      }
    }
  }

  /** Runs after the lines being read. */
  private read(step: () => Promise<void>): Promise<void> {
    this.reading = this.reading.then(step, step);
    return this.reading;
  }

  private get clock(): Clock {
    return this.deps.clock ?? systemClock;
  }

  /** Claude's process stops after a while without a turn or a tool call waiting; its session stays. */
  private armIdle(): void {
    this.clock.clearTimeout(this.idle);
    this.idle = this.clock.setTimeout(() => {
      if (this.turn === undefined && this.pending.size === 0 && this.process !== undefined && !this.ephemeral) {
        void this.closeProcess();
      } else {
        // working, gone already, or closed after its request
      }
    }, IDLE_STOP_MS);
  }

  private setTools(tools: ClaudeCodePayload["tools"]): void {
    const declared: McpTool[] = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.parameters,
      // loaded upfront (the prompt names them); results up to Claude's ceiling stay in the conversation
      _meta: { "anthropic/alwaysLoad": true, "anthropic/maxResultSizeChars": 500_000 },
    }));
    const key = JSON.stringify(declared);
    if (key !== this.toolsKey) {
      this.tools = declared;
      this.toolsKey = key;
      this.bridge?.toolsChanged();
    } else {
      // the same tools
    }
  }

  /**
   * Makes Claude's process hold the conversation this context continues, and says what goes to it:
   * the new messages of a continued conversation; the rest of the context after where Claude's
   * session was cut back to; or the whole context for a new Claude session.
   */
  private async prepare(messages: Message[], launch: Launch): Promise<Delivery> {
    const fingerprints = messages.map(fingerprint);
    const continued = this.continuation(fingerprints);
    const tail = continued !== undefined ? written(messages.slice(continued.count)) : [];
    const cut = continued !== undefined && says(tail) ? undefined : this.cutBack(fingerprints);
    if (continued !== undefined && says(tail)) {
      if (this.process === undefined || this.process.exited || this.launch?.key !== launch.key) {
        await this.start(launch, continued.fork ? { id: continued.session, resume: true, fork: true } : { id: continued.session, resume: true, fork: false });
      } else {
        // the process holds it
      }
      return { kind: "continue", tail, forked: false };
    } else if (cut !== undefined && this.session !== undefined) {
      const rest = written(messages.slice(cut.checkpoint.count));
      await this.start(launch, { id: this.session, resume: true, fork: true, at: cut.checkpoint.uuid, ...(cut.drops !== undefined ? { drops: cut.drops } : {}) });
      // the forked session has the turns up to the cut, under the same ids
      this.checkpoints = [...this.checkpoints.slice(0, cut.index), { count: cut.checkpoint.count, uuid: cut.checkpoint.uuid }];
      this.synced = fingerprints.slice(0, cut.checkpoint.count);
      return rest.every((message) => message.role === "user") ? { kind: "continue", tail: rest, forked: true } : { kind: "reseed", content: reseedInput(rest), forked: true };
    } else {
      await this.anew(launch);
      return { kind: "reseed", content: reseedInput(messages), forked: false };
    }
  }

  /** A new Claude session. */
  private async anew(launch: Launch): Promise<void> {
    await this.start(launch, { id: randomUUID(), resume: false });
    this.checkpoints = [];
  }

  /**
   * The last end of a turn of Claude's this context still has, with something after it to say:
   * where Claude's session is cut back to. The turn dropped with the cut is named when it is the only
   * one (Claude then checks that nothing else goes).
   */
  private cutBack(fingerprints: string[]): { index: number; checkpoint: Checkpoint; drops: string | undefined } | undefined {
    const synced = this.synced;
    for (let index = this.checkpoints.length - 1; index >= 0; index -= 1) {
      const checkpoint = this.checkpoints[index];
      if (checkpoint !== undefined && synced !== undefined && checkpoint.count < fingerprints.length && synced.slice(0, checkpoint.count).every((print, at) => fingerprints[at] === print)) {
        const following = this.checkpoints[index + 1];
        const oneTurn = following === undefined || (index + 1 === this.checkpoints.length - 1 && following.next === undefined);
        return { index, checkpoint, drops: oneTurn ? checkpoint.next : undefined };
      } else {
        // the context left Claude's session before this point
      }
    }
    return undefined;
  }

  /** The Claude session this context continues: the live one, or the one the branch recorded. */
  private continuation(fingerprints: string[]): { session: string; count: number; fork: boolean } | undefined {
    const synced = this.synced;
    const recorded = this.ephemeral ? undefined : this.deps.recorded();
    if (synced !== undefined && this.session !== undefined) {
      const prefix = fingerprints.length >= synced.length && synced.every((print, index) => fingerprints[index] === print);
      return prefix ? { session: this.session, count: synced.length, fork: false } : undefined;
    } else if (recorded !== undefined && fingerprints.length >= recorded.count && digest(fingerprints.slice(0, recorded.count)) === recorded.digest) {
      // a new agent on a branch Claude had: its session forked (another pi session may continue it too)
      this.synced = fingerprints.slice(0, recorded.count);
      return { session: recorded.session, count: recorded.count, fork: true };
    } else {
      return undefined;
    }
  }

  private async start(launch: Launch, session: LaunchSession): Promise<void> {
    await this.closeProcess();
    this.launch = launch;
    // a fork's own id comes with its init
    this.session = session.id;
    this.bridge ??= await Bridge.open(this.deps.runDir, { tools: () => this.tools, callTool: (_name, _args, id) => this.callTool(id) });
    const env = claudeEnv(this.deps.env ?? process.env, { socket: this.bridge.socket, token: this.bridge.token, thinking: launch.thinking });
    const args = claudeArgs({ session, model: launch.model, effort: launch.effort, bridge: this.deps.bridge, systemPrompt: launch.systemPrompt });
    const process_ = new ClaudeProcess(claudeCommand(this.deps.env), args, { cwd: this.deps.cwd(), env, ...(this.deps.spawn !== undefined ? { spawn: this.deps.spawn } : {}), ...(this.deps.clock !== undefined ? { clock: this.deps.clock } : {}) });
    this.process = process_;
    process_.onLine((line) => void this.read(() => this.receive(line)));
    process_.onExit((exit) => {
      this.answerPending("Claude Code exited");
      if (this.process === process_) {
        this.settled(); // no result comes from it any more
      } else {
        // replaced: closeProcess settled its turn
      }
      const turn = this.turn;
      if (turn !== undefined && this.process === process_ && turn.forked && exit.stderr.includes(REFUSED_CUT)) {
        // more than one turn would go with the cut: a new session with the whole context
        void this.restartAnew(turn).catch((error: unknown) => this.fail(turn, error instanceof Error ? error.message : String(error), false));
      } else if (turn !== undefined && this.process === process_) {
        this.fail(turn, `Claude Code exited (${exit.code ?? exit.signal}): ${exit.stderr.trim().split("\n").at(-1) ?? ""}`, false);
      } else {
        // it ended between turns, or was replaced
      }
    });
  }

  /** The turn again in a new Claude session, its whole context as text. */
  private async restartAnew(turn: Turn): Promise<void> {
    if (turn.launch !== undefined) {
      await this.anew(turn.launch);
      turn.forked = false;
      this.deliver({ kind: "reseed", content: reseedInput(turn.messages), forked: false });
      this.synced = turn.messages.map(fingerprint);
    } else {
      throw new Error("Claude Code refused to cut its session back");
    }
  }

  /** What goes to Claude for this request. */
  private deliver(input: Delivery): void {
    const process_ = this.process;
    const session = this.session ?? "";
    if (process_ === undefined) {
      throw new Error("Claude Code is not running");
    } else {
      // as written: harness's prompt is no command, its `@path` mentions are no attachments of Claude's
      const user = (content: ClaudeInputContent[]): void => process_.write({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: session, client_composed: true });
      switch (input.kind) {
        case "reseed":
          this.answerPending("the conversation started anew");
          user(input.content);
          break;
        case "continue": {
          const answered = new Set<string>();
          // the new user messages (the mode's selector, the prompt, steering) as one message of Claude's
          const said: ClaudeInputContent[] = [];
          for (const message of input.tail) {
            if (message.role === "toolResult") {
              answered.add(message.toolCallId);
              this.answer(message.toolCallId, { content: mcpContent(message as ToolResultMessage), isError: message.isError });
            } else if (message.role === "user") {
              said.push(...inputContent(message.content));
            } else {
              // system messages: the prompt and tools went with the launch and the bridge
            }
          }
          // calls pi did not run (its run stopped before them) are answered, so Claude goes on
          this.answerPending("not run", answered);
          if (said.length > 0) {
            user(said);
          } else {
            // tool results only: Claude's turn goes on with them
          }
          break;
        }
        default:
          throw new Error(`unknown delivery: ${JSON.stringify(input satisfies never)}`);
      }
    }
  }

  private callTool(toolUseId: string | undefined): Promise<ToolOutcome> {
    if (toolUseId === undefined) {
      return Promise.resolve({ content: [{ type: "text", text: "harness: the call carries no tool use id" }], isError: true });
    } else {
      const known = this.results.get(toolUseId);
      if (known !== undefined) {
        this.results.delete(toolUseId);
        return Promise.resolve(known);
      } else {
        return new Promise((resolve) => this.pending.set(toolUseId, resolve));
      }
    }
  }

  private answer(toolUseId: string, outcome: ToolOutcome): void {
    const waiting = this.pending.get(toolUseId);
    if (waiting !== undefined) {
      this.pending.delete(toolUseId);
      waiting(outcome);
    } else {
      this.results.set(toolUseId, outcome); // its call comes later
    }
  }

  private answerPending(reason: string, except: Set<string> = new Set()): void {
    for (const [id, waiting] of [...this.pending]) {
      if (!except.has(id)) {
        this.pending.delete(id);
        waiting({ content: [{ type: "text", text: `harness: ${reason}` }], isError: true });
      } else {
        // answered by pi
      }
    }
  }

  /** One line of Claude's stream: what it says of Claude's session, then into the turn in flight. */
  private async receive(line: ClaudeOutput): Promise<void> {
    this.track(line);
    await this.route(line);
  }

  /** Where Claude's session stands: its id, its entries, the ends of its turns. */
  private track(line: ClaudeOutput): void {
    switch (line.type) {
      case "system":
        if (line.subtype === "init") {
          this.session = line.session_id; // a fork's own
        } else {
          // its status, its retries
        }
        break;
      case "assistant":
        this.lastEntry = line.parent_tool_use_id === null ? line.uuid : this.lastEntry;
        break;
      case "user": {
        const last = this.checkpoints.at(-1);
        if (line.isReplay === true && line.uuid !== undefined && last !== undefined && last.next === undefined) {
          last.next = line.uuid; // the message that starts the turn after it
        } else {
          // a tool's result, or a message within a turn
        }
        break;
      }
      case "result":
        if (this.turnEnd !== undefined && this.lastEntry !== undefined && !line.is_error) {
          this.checkpoints.push({ count: this.turnEnd, uuid: this.lastEntry });
        } else {
          // no turn of Claude's ended here (it failed, or was stopped)
        }
        this.turnEnd = undefined;
        this.lastEntry = undefined;
        this.settled();
        break;
      default:
        break; // stream events, control answers, rate limit events
    }
  }

  /** A line into the turn in flight, or kept for the next one. */
  private async route(line: ClaudeOutput): Promise<void> {
    const turn = this.turn;
    if (this.draining) {
      this.draining = line.type !== "result"; // the stopped turn's rest
    } else if (turn === undefined) {
      this.queue.push(line);
    } else {
      switch (line.type) {
        case "stream_event":
          if (line.parent_tool_use_id === null) {
            await turn.options?.onProviderStreamEvent?.(line.event, turn.model);
            this.event(turn, line.event);
          } else {
            // Claude has no subagents of its own here
          }
          break;
        case "system":
          if (line.subtype === "api_retry" && line.retry_delay_ms >= LIMIT_DIALOG_MS) {
            void this.askAboutLimit(turn, line.retry_delay_ms);
          } else {
            // its init, its status
          }
          break;
        case "result":
          if (line.is_error && turn.forked && (line.errors ?? []).some((error) => error.startsWith(REFUSED_CUT))) {
            // the cut refused: the process exits, and the turn goes to a new session then
          } else if (line.is_error) {
            // its turn ended with it: nothing more to drop
            this.fail(turn, line.api_error ?? line.result ?? line.errors?.join("; ") ?? `Claude Code: ${line.subtype}`, false);
          } else {
            // the end of an earlier turn
          }
          break;
        default:
          break; // control answers, rate limit events, its own echo of messages: nothing of the message
      }
    }
  }

  /** Claude's stream event as pi's. */
  private event(turn: Turn, event: ClaudeStreamEvent): void {
    const message = turn.message;
    const stream = turn.stream;
    const typed = event as { type: string; index?: number; message?: { id?: string; usage?: ClaudeUsage }; content_block?: { type: string; id?: string; name?: string }; delta?: Record<string, unknown>; usage?: ClaudeUsage };
    switch (typed.type) {
      case "message_start":
        this.limitDialog?.abort();
        if (typed.message?.id !== undefined) {
          message.responseId = typed.message.id;
        } else {
          // no id
        }
        this.usage(turn, typed.message?.usage);
        turn.started = true;
        stream.push({ type: "start", partial: message });
        break;
      case "content_block_start": {
        const block = typed.content_block;
        const index = message.content.length;
        if (block?.type === "tool_use") {
          message.content.push({ type: "toolCall", id: String(block.id), name: String(block.name).startsWith(MCP_PREFIX) ? String(block.name).slice(MCP_PREFIX.length) : String(block.name), arguments: {} });
          turn.blocks.set(typed.index ?? -1, { index, json: "" });
          stream.push({ type: "toolcall_start", contentIndex: index, partial: message });
        } else if (block?.type === "thinking" || block?.type === "redacted_thinking") {
          message.content.push({ type: "thinking", thinking: "", ...(block.type === "redacted_thinking" ? { redacted: true } : {}) });
          turn.blocks.set(typed.index ?? -1, { index });
          stream.push({ type: "thinking_start", contentIndex: index, partial: message });
        } else {
          message.content.push({ type: "text", text: "" });
          turn.blocks.set(typed.index ?? -1, { index });
          stream.push({ type: "text_start", contentIndex: index, partial: message });
        }
        break;
      }
      case "content_block_delta": {
        const mapped = turn.blocks.get(typed.index ?? -1);
        const block = mapped !== undefined ? message.content[mapped.index] : undefined;
        const delta = typed.delta ?? {};
        if (mapped === undefined || block === undefined) {
          break; // a delta of a block whose start was not seen
        } else if (delta.type === "text_delta" && block.type === "text") {
          block.text += String(delta.text ?? "");
          stream.push({ type: "text_delta", contentIndex: mapped.index, delta: String(delta.text ?? ""), partial: message });
        } else if (delta.type === "thinking_delta" && block.type === "thinking") {
          block.thinking += String(delta.thinking ?? "");
          stream.push({ type: "thinking_delta", contentIndex: mapped.index, delta: String(delta.thinking ?? ""), partial: message });
        } else if (delta.type === "signature_delta" && block.type === "thinking") {
          block.thinkingSignature = `${block.thinkingSignature ?? ""}${String(delta.signature ?? "")}`;
        } else if (delta.type === "input_json_delta" && block.type === "toolCall") {
          mapped.json = `${mapped.json ?? ""}${String(delta.partial_json ?? "")}`;
          block.arguments = parseStreamingJson(mapped.json) as ToolCall["arguments"];
          stream.push({ type: "toolcall_delta", contentIndex: mapped.index, delta: String(delta.partial_json ?? ""), partial: message });
        } else {
          // another delta: nothing to draw
        }
        break;
      }
      case "content_block_stop": {
        const mapped = turn.blocks.get(typed.index ?? -1);
        const block = mapped !== undefined ? message.content[mapped.index] : undefined;
        if (mapped === undefined || block === undefined) {
          break;
        } else if (block.type === "text") {
          stream.push({ type: "text_end", contentIndex: mapped.index, content: block.text, partial: message });
        } else if (block.type === "thinking") {
          stream.push({ type: "thinking_end", contentIndex: mapped.index, content: block.thinking, partial: message });
        } else {
          try {
            block.arguments = JSON.parse(mapped.json === undefined || mapped.json === "" ? "{}" : mapped.json) as ToolCall["arguments"];
          } catch {
            block.arguments = {};
            block.argumentsError = `the arguments are not a JSON object: ${mapped.json ?? ""}`;
          }
          stream.push({ type: "toolcall_end", contentIndex: mapped.index, toolCall: block, partial: message });
        }
        break;
      }
      case "message_delta":
        message.rawStopReason = typeof typed.delta?.stop_reason === "string" ? typed.delta.stop_reason : undefined;
        this.usage(turn, typed.usage);
        break;
      case "message_stop": {
        const reason = stopReasonOf(message.rawStopReason, message.content.some((block) => block.type === "toolCall"));
        message.stopReason = reason;
        message.endTurn = reason === "stop";
        this.synced = [...(this.synced ?? []), fingerprint(message)];
        // Claude's turn ends with it: a point to cut back to once its result comes (the next request waits
        // for that); a tool call's stop is no end, Claude waits for its result
        this.turnEnd = reason === "stop" ? this.synced.length : undefined;
        if (reason === "stop") {
          this.settled();
          let resolve = (): void => undefined;
          const done = new Promise<void>((settle) => (resolve = settle));
          this.settling = { done, resolve };
        } else {
          // Claude's turn goes on with the tool's result
        }
        turn.finish();
        stream.push({ type: "done", reason, message });
        stream.end(message);
        break;
      }
      default:
        break; // pings and newer events
    }
  }

  private usage(turn: Turn, usage: ClaudeUsage | undefined): void {
    if (usage !== undefined) {
      const current = turn.message.usage;
      const next: Usage = {
        input: usage.input_tokens ?? current.input,
        output: usage.output_tokens ?? current.output,
        cacheRead: usage.cache_read_input_tokens ?? current.cacheRead,
        cacheWrite: usage.cache_creation_input_tokens ?? current.cacheWrite,
        totalTokens: 0,
        cost: current.cost,
      };
      next.totalTokens = next.input + next.output + next.cacheRead + next.cacheWrite;
      next.cost = calculateCost(turn.model, next);
      turn.message.usage = next;
    } else {
      // no usage in this event
    }
  }

  /** Claude waits for its subscription's limit: the operator waits or stops the run. */
  private async askAboutLimit(turn: Turn, delayMs: number): Promise<void> {
    this.limitDialog?.abort();
    const controller = new AbortController();
    this.limitDialog = controller;
    const at = new Date(this.now() + delayMs).toLocaleString();
    const answer = await this.deps.interactions.ask(
      "choice",
      { title: `Claude waits for its subscription's limit (until about ${at})`, options: [{ id: "wait", title: "Wait" }, { id: "stop", title: "Stop the run (choose another model to go on)" }] },
      { signal: controller.signal },
    );
    if (answer === undefined || "cancelled" in answer || answer.id === "wait" || this.turn !== turn) {
      return; // waits on, or the wait ended by itself
    } else {
      this.process?.interrupt(() => !this.draining);
      this.fail(turn, "Claude waited for its subscription's limit; the operator stopped the run", true);
    }
  }

  private abort(turn: Turn): void {
    if (this.turn === turn && turn.delivered) {
      this.draining = true;
      this.process?.interrupt(() => !this.draining);
      this.answerPending("aborted");
    } else {
      // nothing went to Claude yet, or it is over
    }
    turn.finish();
    turn.message.stopReason = "aborted";
    turn.message.errorMessage = "Request was aborted";
    turn.stream.push({ type: "error", reason: "aborted", error: turn.message });
    turn.stream.end(turn.message);
  }

  /** `drain`: Claude still sends the rest of this turn (dropped until its result). */
  private fail(turn: Turn, error: string, drain: boolean): void {
    if (this.turn === turn) {
      this.draining = drain && turn.delivered && this.process?.exited === false;
      this.answerPending("the request failed");
    } else {
      // over already
    }
    turn.finish();
    turn.message.stopReason = "error";
    turn.message.errorMessage = error;
    turn.stream.push({ type: "error", reason: "error", error: turn.message });
    turn.stream.end(turn.message);
  }

  private async closeProcess(): Promise<void> {
    const current = this.process;
    this.process = undefined;
    this.draining = false;
    this.queue.length = 0;
    this.turnEnd = undefined;
    this.lastEntry = undefined;
    this.settled();
    this.answerPending("Claude Code restarted");
    await current?.close();
  }

  /** Claude's turn has its end in its session (or never will): a request waiting for it goes on. */
  private settled(): void {
    const settling = this.settling;
    this.settling = undefined;
    settling?.resolve();
  }

  /** Ends its process and bridge (the session closes). */
  async close(): Promise<void> {
    this.clock.clearTimeout(this.idle);
    await this.closeProcess();
    this.bridge?.close();
    this.bridge = undefined;
    this.synced = undefined;
    this.session = undefined;
    this.checkpoints = [];
  }
}

/** `forked`: to a session cut back (Claude may refuse the cut). */
type Delivery = { kind: "continue"; tail: Message[]; forked: boolean } | { kind: "reseed"; content: ClaudeInputContent[]; forked: boolean };

/** The messages without the assistant messages that failed or were stopped: Claude's session has its own end of them. */
function written(messages: Message[]): Message[] {
  return messages.filter((message) => !(message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted")));
}

/** New messages Claude takes on its input and its MCP calls: none of an assistant, something to say. */
function says(tail: Message[]): boolean {
  return !tail.some((message) => message.role === "assistant") && tail.some((message) => message.role === "user" || message.role === "toolResult");
}
