// One cell of the matrix: a new session on the case's checkout with the cell's model and instruction
// set, the case's turns sent one by one in Plan Mode, each after the model settled on the one before.
// Everything is kept in the cell's directory: the session's file as the hub stored it, every record the
// agent streamed, each interaction and how it was answered, and the cell's result (result.json, written
// last: a cell without it did not finish, and a resumed run runs it again).

import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HubConnection } from "#client/connection.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { parseModelRef } from "#protocol/model-ref.ts";
import type { HarnessState } from "#protocol/state.ts";
import type { Case } from "./cases.ts";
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

/** The agent's stream as the cell follows it: settles and reloads awaited, interactions declined, every record kept. */
class Follower {
  private settled = true;
  private waiters: { until: (state: Follower) => boolean; resolve: () => void }[] = [];
  reloaded = 0;
  interactions = 0;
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
    } else if (record.type === "harness_ui" && record.method === "notify" && typeof record.message === "string" && /^(not )?reloaded/.test(record.message)) {
      this.reloaded++;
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
  let agentId: string | undefined;
  let session: { id: string; file?: string } | undefined;
  let follower: Follower | undefined;
  const offs: (() => void)[] = [];
  try {
    const { sessionId } = await connection.request("session_new", { cwd });
    const { agent } = await connection.request("agent_start", { cwd, sessionId });
    agentId = agent.id;
    session = { id: agent.sessionId, ...(agent.sessionFile !== undefined ? { file: agent.sessionFile } : {}) };
    const id = agent.id;
    const answers = join(dir, "interactions.jsonl");
    const following = new Follower(join(dir, "records.jsonl"), (request) => {
      const answer = declined(request);
      appendFileSync(answers, `${JSON.stringify({ request, answer })}\n`);
      void connection.call(id, { type: "harness_interaction_response", interactionId: request.id, answer }).catch(() => undefined);
    });
    follower = following;
    offs.push(connection.onHap((from, record) => (from === id ? following.receive(record as Record<string, unknown>) : undefined)));
    offs.push(connection.onEvent((event) => (event.ev === "agent_exited" && event.agent === id ? following.exit(event.error ?? `exit ${String(event.code)}`) : undefined)));
    await connection.request("agent_attach", { agent: id, level: "full" });

    {
      const parsed = parseModelRef(cell.model);
      if (parsed === undefined) {
        throw new Error(`${cell.model}: not a model reference (provider/model[:thinking])`);
      } else {
        const ref = `${parsed.provider}/${parsed.name}`;
        await connection.call(id, { type: "harness_model_select", choice: { ref, ...(parsed.thinking !== undefined ? { thinking: parsed.thinking } : {}) } });
      }
    }

    if (cell.set !== "current") {
      const before = following.reloaded;
      await connection.call(id, { type: "harness_instructions_set", name: cell.set, of: "session" });
      await following.wait((state) => state.reloaded > before);
    } else {
      // a new session runs on the current set
    }

    for (const [index, text] of benchCase.turns.entries()) {
      const turnStarted = Date.now();
      let working = false;
      const settledAgain = following.wait((state) => {
        working ||= !state.isSettled();
        return working && state.isSettled();
      });
      const answer = (await connection.call(id, { type: "harness_prompt", text, mode: "plan" })) as { disposition?: unknown };
      await settledAgain;
      const turnEnded = Date.now();
      turns.push({ turn: index + 1, startedAt: new Date(turnStarted).toISOString(), endedAt: new Date(turnEnded).toISOString(), ms: turnEnded - turnStarted, disposition: answer.disposition });
    }

    {
      // a new session's file is written with its first message: its path is the session's view now
      const snapshot = (await connection.call(id, { type: "harness_snapshot", limit: 1 })) as { session?: { file?: string } };
      if (snapshot.session?.file !== undefined) {
        session = { ...session, file: snapshot.session.file };
      } else {
        // no file: finish() says so
      }
    }

    return finish(dir, { cell, status: "done", ...sessionFields(session), startedAt, endedAt: new Date().toISOString(), turns, interactions: follower.interactions });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return finish(dir, { cell, status: "failed", error: message, ...sessionFields(session), startedAt, endedAt: new Date().toISOString(), turns, interactions: follower?.interactions ?? 0 });
  } finally {
    for (const off of offs) {
      off();
    }
    if (agentId !== undefined) {
      await connection.request("agent_close", { agent: agentId }).catch(() => undefined);
    } else {
      // no agent started
    }
  }
}

function sessionFields(session: { id: string; file?: string } | undefined): Pick<CellResult, "sessionId" | "sessionFile"> {
  if (session === undefined) {
    return {};
  } else {
    return { sessionId: session.id, ...(session.file !== undefined ? { sessionFile: session.file } : {}) };
  }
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
