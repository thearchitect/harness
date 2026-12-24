// One cell of the matrix: a new session on the case's checkout with the cell's model and instruction
// set, the case's turns sent one by one in Plan Mode, each after the model settled on the one before.
// Everything is kept in the cell's directory: the session's file as the hub stored it, every record the
// agent streamed, each interaction and how it was answered, and the cell's result (result.json, written
// last: a cell without it did not finish, and a resumed run runs it again).

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HubConnection } from "#client/connection.ts";
import type { SnapshotData } from "#protocol/hap.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { parseModelRef } from "#protocol/model-ref.ts";
import type { HarnessState } from "#protocol/state.ts";
import { turnsIn, type Case } from "./cases.ts";
import type { Cell } from "./matrix.ts";

export type TurnResult = { turn: number; startedAt: string; endedAt: string; ms: number; disposition: unknown };

export type CellResult = {
  cell: Cell;
  status: "done" | "failed";
  error?: string;
  sessionId?: string;
  sessionFile?: string;
  startedAt: string;
  endedAt: string;
  turns: TurnResult[];
  /** Interactions the model opened: nobody answers in a run, each was declined. */
  interactions: number;
};

/** The answer to an interaction nobody is there to answer: declined, saying why, by its kind. */
function declined(request: InteractionRequest): unknown {
  const why = "No operator in this benchmark run: nobody can answer. Go on without it.";
  switch (request.kind) {
    case "gate":
      return { action: "reject", comment: why };
    case "secret":
      return { cancelled: true, comment: why };
    case "questions":
    case "choice":
    case "pi-dialog":
    case "login":
      return { cancelled: true };
    case "display":
      return { done: true };
    default: {
      const never: never = request;
      throw new Error(`unknown interaction: ${JSON.stringify(never)}`);
    }
  }
}

/** A model's answer that ended in an error: the provider's message, after pi's retries. */
export class ProviderError extends Error {
  /** A subscription's or an account's limit reached (its window, a quota, too many requests): the work waits for its reset. */
  readonly limit: boolean;

  constructor(message: string) {
    super(`the model's answer failed: ${message}`);
    this.limit = /rate.?limit|usage.?limit|limit (reached|exceeded)|quota|too many requests|\b429\b|insufficient.?quota|exceeded your current/i.test(message);
  }
}

function isFailedAnswer(message: unknown): message is { errorMessage?: string } {
  const answer = message as { role?: string; stopReason?: string } | undefined;
  return answer?.role === "assistant" && answer.stopReason === "error";
}

/** The agent's stream as the cell follows it: settles and reloads awaited, interactions declined, every record kept. */
class Follower {
  private settled = true;
  private waiters: { until: (state: Follower) => boolean; resolve: () => void }[] = [];
  reloaded = 0;
  /** The session's instruction set, as its state last told it (none before a state came). */
  instructions: string | undefined;
  interactions = 0;
  /** The model's answers that ended in an error (the provider's, after pi's own retries), in order. */
  errors: string[] = [];
  ended: string | undefined;

  private readonly records: string;
  private readonly answer: (request: InteractionRequest) => void;

  constructor(records: string, answer: (request: InteractionRequest) => void) {
    this.records = records;
    this.answer = answer;
  }

  receive(record: Record<string, unknown>): void {
    appendFileSync(this.records, `${JSON.stringify(record)}\n`);
    if (record.type === "harness_state") {
      this.settled = (record.state as HarnessState).settled;
      this.instructions = (record.state as HarnessState).instructions;
    } else if (record.type === "harness_ui" && record.method === "notify" && typeof record.message === "string" && /^(not )?reloaded/.test(record.message)) {
      this.reloaded++;
    } else if (record.type === "message_end" && isFailedAnswer(record.message)) {
      this.errors.push(record.message.errorMessage ?? "the model's answer ended in an error");
    } else if (record.type === "harness_interaction_request") {
      this.interactions++;
      this.answer(record.request as InteractionRequest);
    } else {
      // kept, nothing to follow
    }
    this.check();
  }

  exit(why: string): void {
    this.ended = why;
    this.check();
  }

  isSettled(): boolean {
    return this.settled;
  }

  /** Resolves when `until` holds, or rejects when the agent ended first. */
  wait(until: (state: Follower) => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiters.push({
        until: (state) => {
          if (state.ended !== undefined) {
            reject(new Error(`its agent ended: ${state.ended}`));
            return true;
          } else {
            return until(state);
          }
        },
        resolve,
      });
      this.check();
    });
  }

  private check(): void {
    this.waiters = this.waiters.filter((waiter) => {
      if (waiter.until(this)) {
        waiter.resolve();
        return false;
      } else {
        return true;
      }
    });
  }
}

/** Runs one cell into `dir`. Never throws: a failure is the cell's result. */
export async function runCell(connection: HubConnection, cell: Cell, benchCase: Case, cwd: string, dir: string): Promise<CellResult> {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cell.json"), `${JSON.stringify({ ...cell, case: benchCase.file, cwd }, null, 2)}\n`);
  const startedAt = new Date().toISOString();
  const turns: TurnResult[] = [];
  let conversation: Conversation | undefined;
  try {
    conversation = await Conversation.open(connection, { cwd, model: cell.model, set: cell.set, dir });
    for (const text of turnsIn(benchCase, cell.language)) {
      turns.push(await conversation.say(text));
    }
    const sessionFile = await conversation.sessionFile();
    return finish(dir, { cell, status: "done", sessionId: conversation.sessionId, ...(sessionFile !== undefined ? { sessionFile } : {}), startedAt, endedAt: new Date().toISOString(), turns, interactions: conversation.interactions() });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const sessionFile = await conversation?.sessionFile().catch(() => undefined);
    return finish(dir, {
      cell,
      status: "failed",
      error: message,
      ...(conversation !== undefined ? { sessionId: conversation.sessionId } : {}),
      ...(sessionFile !== undefined ? { sessionFile } : {}),
      startedAt,
      endedAt: new Date().toISOString(),
      turns,
      interactions: conversation?.interactions() ?? 0,
    });
  } finally {
    await conversation?.close();
  }
}

/**
 * A session of the bench's hub as a conversation: opened on a directory with a model and an
 * instruction set, its messages said one by one in Plan Mode (each resolves when the agent settled),
 * interactions declined, every record kept in `dir`. The cells and the bench's own roles (roles.ts)
 * talk through it.
 */
export class Conversation {
  readonly sessionId: string;
  private readonly connection: HubConnection;
  private readonly agentId: string;
  private readonly follower: Follower;
  private readonly offs: (() => void)[];
  private readonly dir: string;
  private said = 0;

  private constructor(connection: HubConnection, agentId: string, sessionId: string, follower: Follower, offs: (() => void)[], dir: string) {
    this.connection = connection;
    this.agentId = agentId;
    this.sessionId = sessionId;
    this.follower = follower;
    this.offs = offs;
    this.dir = dir;
  }

  /**
   * `set`: the instruction set the session runs on. A new session takes the set chosen last on the hub
   * (another cell's): it is set unless it is that one already, and the session's extensions have
   * loaded it again before the first message.
   */
  static async open(connection: HubConnection, options: { cwd: string; model: string; set: string; dir: string }): Promise<Conversation> {
    mkdirSync(options.dir, { recursive: true });
    const parsed = parseModelRef(options.model);
    if (parsed === undefined) {
      throw new Error(`${options.model}: not a model reference (provider/model[:thinking])`);
    } else {
      const { sessionId } = await connection.request("session_new", { cwd: options.cwd });
      const { agent } = await connection.request("agent_start", { cwd: options.cwd, sessionId });
      const id = agent.id;
      const answers = join(options.dir, "interactions.jsonl");
      const follower = new Follower(join(options.dir, "records.jsonl"), (request) => {
        const answer = declined(request);
        appendFileSync(answers, `${JSON.stringify({ request, answer })}\n`);
        void connection.call(id, { type: "harness_interaction_response", interactionId: request.id, answer }).catch(() => undefined);
      });
      const offs = [
        connection.onHap((from, record) => (from === id ? follower.receive(record as Record<string, unknown>) : undefined)),
        connection.onEvent((event) => (event.ev === "agent_exited" && event.agent === id ? follower.exit(event.error ?? `exit ${String(event.code)}`) : undefined)),
      ];
      const conversation = new Conversation(connection, id, agent.sessionId, follower, offs, options.dir);
      try {
        await connection.request("agent_attach", { agent: id, level: "full" });
        await connection.call(id, { type: "harness_model_select", choice: { ref: `${parsed.provider}/${parsed.name}`, ...(parsed.thinking !== undefined ? { thinking: parsed.thinking } : {}) } });
        const { state } = (await connection.call(id, { type: "harness_snapshot", limit: 1 })) as SnapshotData;
        if (state.instructions !== options.set) {
          const before = follower.reloaded;
          await connection.call(id, { type: "harness_instructions_set", name: options.set, of: "session" });
          await follower.wait((state) => state.instructions === options.set && state.reloaded > before);
        } else {
          // the session runs on it already
        }
        return conversation;
      } catch (error) {
        await conversation.close();
        throw error;
      }
    }
  }

  /** Sends a message in Plan Mode; resolves when the agent settled on it. */
  async say(text: string): Promise<TurnResult> {
    const started = Date.now();
    let working = false;
    const settledAgain = this.follower.wait((state) => {
      working ||= !state.isSettled();
      return working && state.isSettled();
    });
    const failedBefore = this.follower.errors.length;
    const answer = (await this.connection.call(this.agentId, { type: "harness_prompt", text, mode: "plan" })) as { disposition?: unknown };
    await settledAgain;
    const ended = Date.now();
    this.said++;
    const failed = this.follower.errors.slice(failedBefore);
    if (failed.length > 0) {
      // the provider refused or failed: the turn has no answer to go on from
      throw new ProviderError(failed.at(-1) as string);
    } else {
      // answered
    }
    return { turn: this.said, startedAt: new Date(started).toISOString(), endedAt: new Date(ended).toISOString(), ms: ended - started, disposition: answer.disposition };
  }

  /** The session's file, as its view names it. */
  async sessionFile(): Promise<string | undefined> {
    const snapshot = (await this.connection.call(this.agentId, { type: "harness_snapshot", limit: 1 })) as SnapshotData;
    return snapshot.session.sessionFile;
  }

  /** The text of the agent's last answer, as the session stores it. */
  async lastAnswer(): Promise<string> {
    const file = await this.sessionFile();
    if (file === undefined) {
      throw new Error("the session has no file yet: nothing was said");
    } else {
      return lastAnswerOf(file);
    }
  }

  interactions(): number {
    return this.follower.interactions;
  }

  /** Closes its agent and keeps its session's file in its directory (session.jsonl): what it said and what that cost (costs.ts). */
  async close(): Promise<void> {
    const file = this.said > 0 ? await this.sessionFile().catch(() => undefined) : undefined;
    for (const off of this.offs) {
      off();
    }
    await this.connection.request("agent_close", { agent: this.agentId }).catch(() => undefined);
    if (file !== undefined && existsSync(file)) {
      copyFileSync(file, join(this.dir, "session.jsonl"));
    } else {
      // nothing said, or a session gone before it was written: nothing to keep
    }
  }
}

/** The text of the last assistant message with words, in a stored session. */
export function lastAnswerOf(sessionFile: string): string {
  const texts = readFileSync(sessionFile, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { type: string; message?: { role: string; content: string | { type: string; text?: string }[] } })
    .flatMap((entry) => (entry.type === "message" && entry.message?.role === "assistant" ? [entry.message.content] : []))
    .map((content) => (typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("\n")))
    .filter((text) => text.trim() !== "");
  return texts.at(-1) ?? "";
}

/** The cell's result written last, the session's file copied beside it. */
function finish(dir: string, result: CellResult): CellResult {
  if (result.sessionFile !== undefined) {
    try {
      copyFileSync(result.sessionFile, join(dir, "session.jsonl"));
    } catch (error) {
      result.status = "failed";
      result.error = `${result.error ?? ""} the session's file not copied: ${String(error)}`.trim();
    }
  } else if (result.status === "done") {
    result.status = "failed";
    result.error = "its session has no file";
  } else {
    // failed before its session had one
  }
  writeFileSync(join(dir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
