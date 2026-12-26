// The model's tools for the session's tasks and journal, and the operator's commands that show
// them. One tool starts a task of either kind (`task_start`: a command or a subagent); the others
// act on a task by its id or read the journal. A list is of rows (`task_list`, `event_list`: ids and
// what tells them apart), its items are got whole by id (`task_get`, `event_get`): a list that grows
// with the session never floods the model's context. Every result is a typed object
// (structuredContent: what codemode scripts get) and the same object as YAML text (what the model
// reads). Their texts, the rules of their use among them, are the instruction sets' (`tools.task_*`,
// `tools.event_*`).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { Type, type TSchema } from "typebox";
import { isRunMode } from "#protocol/modes.ts";
import type { RunMode } from "#protocol/state.ts";
import { eventForModel, eventRow, STATUS_ENTRY, taskForModel, taskRow, type HarnessEvent, type Task } from "#protocol/tasks.ts";
import { scratchWorkspaceRoot } from "../core/authorize.ts";
import { interruptedError, type Interrupts } from "../core/interrupts.ts";
import { named, optional } from "../core/schema-texts.ts";
import { registerOwnTool } from "../core/tool-texts.ts";
import { toYaml } from "../core/yaml.ts";
import { commandEnv, commandLogDir, prepareRun } from "../tools/run.ts";
import { shellLaunch } from "../tools/shell.ts";
import type { Commands } from "./command.ts";
import type { BashCalls } from "../tools/builtins.ts";
import type { Journal } from "./journal.ts";
import { readLog } from "./log-read.ts";
import type { Subagents, SubagentWaitOutcome } from "./subagent.ts";
import type { TaskBook } from "./tasks.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";

const MODE = Type.Union([Type.Literal("plan"), Type.Literal("build")]);

// shared by the tools' results: their texts are the instruction set's `schemas.task` and `schemas.event`
const TASK_SCHEMA = named(
  "task",
  Type.Object({
    id: Type.String(),
    kind: Type.Union([Type.Literal("command"), Type.Literal("subagent")]),
    name: Type.Optional(Type.String()),
    title: Type.String(),
    state: Type.Union([Type.Literal("running"), Type.Literal("waiting"), Type.Literal("done"), Type.Literal("failed"), Type.Literal("stopped")]),
    result: Type.String(),
    started: Type.String(),
    seconds: Type.Number(),
    resultMode: Type.Optional(MODE),
    facts: Type.Record(Type.String(), Type.Unknown()),
  }),
);

const EVENT_SCHEMA = named(
  "event",
  Type.Object({
    id: Type.String(),
    at: Type.String(),
    source: Type.String(),
    text: Type.String(),
    facts: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    task: optional(TASK_SCHEMA),
  }),
);

// the rows of the lists: their texts are the instruction set's `schemas.task_row` and `schemas.event_row`
const TASK_ROW_SCHEMA = named(
  "task_row",
  Type.Object({
    id: Type.String(),
    name: Type.Optional(Type.String()),
    state: Type.Union([Type.Literal("running"), Type.Literal("waiting"), Type.Literal("done"), Type.Literal("failed"), Type.Literal("stopped")]),
  }),
);

const EVENT_ROW_SCHEMA = named(
  "event_row",
  Type.Object({
    id: Type.String(),
    at: Type.String(),
    source: Type.String(),
    task: Type.Optional(Type.String()),
  }),
);

const TASK_RESULT_SCHEMA = Type.Object({
  task: TASK_SCHEMA,
  ended: Type.Optional(Type.String()),
  event: optional(EVENT_SCHEMA),
});

export type TaskToolsDeps = {
  book: TaskBook;
  journal: Journal;
  commands: Commands;
  /** The bash calls running: /background hands them over as tasks. */
  bashCalls: BashCalls;
  subagents: Subagents;
  interrupts: Interrupts;
  /** pi's agent directory (the shell's settings). */
  agentDir: string;
  /** The mode of the run going on: the mode a task it starts has its end handled in. */
  mode: () => RunMode;
  /** The model the session is on (a reference with its level, else an exact model): a subagent's when its task names none. */
  model: (ctx: ExtensionContext) => string | undefined;
  /** This session is a subagent: it starts no subagents. */
  subagent: boolean;
};

function regex(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch (error) {
    throw new Error(`not a regular expression: ${pattern} (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** A typed result: the object for scripts, its YAML for the model. */
function result(value: Record<string, unknown>): { content: { type: "text"; text: string }[]; details: Record<string, unknown>; structuredContent: never } {
  return { content: [{ type: "text", text: toYaml(value) }], details: value, structuredContent: value as never };
}

function taskView(task: Task): Record<string, unknown> {
  return taskForModel(task, Date.now());
}

function eventView(event: HarnessEvent): Record<string, unknown> {
  return eventForModel(event, Date.now());
}

export function registerTaskTools(pi: ExtensionAPI, deps: TaskToolsDeps): void {
  const { book, journal, commands, subagents, interrupts } = deps;

  const require = (id: string): Task => {
    const task = book.get(id);
    if (task === undefined) {
      throw new Error(`no task ${id}: task_list lists the tasks of this session`);
    } else {
      return task;
    }
  };

  /** How a subagent's run in the foreground ended there: its end (with its event), or moved to the background by the operator. */
  const foregroundEnd = (outcome: SubagentWaitOutcome): Record<string, unknown> => {
    switch (outcome.kind) {
      case "exit": {
        const event = outcome.event ?? journal.list({ task: outcome.task.id }).at(-1);
        return { task: taskView(outcome.task), ended: "its end", ...(event !== undefined ? { event: eventView(event) } : {}) };
      }
      case "moved":
        return { task: taskView(outcome.task), ended: "moved to the background by the operator (its end will be told)" };
      case "aborted":
      case "timeout":
        throw new Error(`a run in the foreground ends by its end or the operator's move: not by ${outcome.kind}`);
      default:
        throw new Error(`unknown wait outcome: ${JSON.stringify(outcome satisfies never)}`);
    }
  };

  registerOwnTool(pi, {
    name: "task_start",
    label: "Start task",
    parameters: Type.Object({
      command: Type.Optional(
        Type.Object({
          command: Type.String(),
          cwd: Type.Optional(Type.String()),
          name: Type.Optional(Type.String()),
          watch: Type.Optional(Type.Array(Type.String())),
          timeout_s: Type.Union([Type.Number({ minimum: 1 }), Type.Null()]),
          expect_s: Type.Union([Type.Number({ minimum: 1 }), Type.Null()]),
        }),
      ),
      subagent: Type.Optional(
        Type.Object({
          name: Type.String(),
          prompt: Type.String(),
          cwd: Type.String(),
          fork: Type.Optional(Type.String()),
          model: Type.Optional(Type.String()),
          mode: Type.Union([Type.Literal("plan"), Type.Literal("build")]),
          foreground: Type.Optional(Type.Boolean()),
        }),
      ),
    }),
    outputSchema: TASK_RESULT_SCHEMA as TSchema,
    executionMode: "sequential",
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      // its end is handled in the mode of this run, never in a higher one
      const resultMode = deps.mode();
      if ((params.command === undefined) === (params.subagent === undefined)) {
        throw new Error("task_start takes exactly one of `command` and `subagent`");
      } else if (params.command !== undefined && typeof params.command.timeout_s === "number" && typeof params.command.expect_s !== "number") {
        throw new Error("command.expect_s: how long the work should take, in seconds — a task with a result (a timeout_s) has one");
      } else if (params.command !== undefined) {
        const workspace = await scratchWorkspaceRoot(ctx);
        const shell = shellLaunch(ctx.cwd, deps.agentDir);
        const task = commands.start({
          command: params.command.command,
          cwd: resolve(ctx.cwd, params.command.cwd ?? "."),
          shell,
          prepared: await prepareRun(params.command.command, shell),
          ...(params.command.name !== undefined ? { name: params.command.name } : {}),
          resultMode,
          env: commandEnv(ctx, deps.agentDir),
          logDir: commandLogDir(workspace, "tasks", toolCallId),
          watch: (params.command.watch ?? []).map(regex),
          ...(typeof params.command.timeout_s === "number" ? { timeoutMs: params.command.timeout_s * 1000 } : {}),
          ...(typeof params.command.timeout_s === "number" && typeof params.command.expect_s === "number" ? { expectMs: params.command.expect_s * 1000 } : {}),
        });
        return result({ task: taskView(task) });
      } else if (deps.subagent) {
        throw new Error("a subagent starts no subagents of its own");
      } else {
        const options = params.subagent;
        if (options === undefined) {
          throw new Error("task_start takes exactly one of `command` and `subagent`");
        } else {
          const mode: unknown = options.mode;
          if (!isRunMode(mode)) {
            throw new Error("subagent.mode: plan or build — the mode its own work runs in");
          } else {
            // named
          }
          const model = options.model ?? deps.model(ctx);
          const foreground = options.foreground === true;
          const task = await subagents.start({
            name: options.name,
            prompt: options.prompt,
            cwd: resolve(ctx.cwd, options.cwd),
            ...(options.fork !== undefined ? { fork: options.fork } : {}),
            mode,
            ...(model !== undefined ? { model } : {}),
            resultMode,
            foreground,
            pi,
            ctx,
          });
          if (foreground) {
            // the operator's: until its end; "/-" stops it, /background moves it
            const interrupt = interrupts.register(toolCallId);
            const aborted = signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal;
            try {
              const waiting = subagents.wait(task.id, undefined, aborted);
              await subagents.begin(task.id);
              const outcome = await waiting;
              if (outcome.kind === "aborted") {
                await subagents.stop(task.id, "operator");
                const ended = await subagents.wait(task.id, undefined);
                throw interruptedError(new Error(toYaml(foregroundEnd(ended))), interrupt.reason());
              } else {
                // its transcript is drawn below the call: the row shows the call alone (presentation/task.ts)
                const shown = result(foregroundEnd(outcome));
                return outcome.kind === "exit" ? { ...shown, details: { ...shown.details, foreground: true } } : shown;
              }
            } finally {
              interrupts.release(toolCallId);
            }
          } else {
            await subagents.begin(task.id);
            return result({ task: taskView(task) });
          }
        }
      }
    },
  });

  registerOwnTool(pi, {
    name: "task_list",
    label: "Tasks",
    parameters: Type.Object({}),
    outputSchema: Type.Object({ tasks: Type.Array(TASK_ROW_SCHEMA) }) as TSchema,
    executionMode: "parallel",
    async execute() {
      return result({ tasks: book.list().map(taskRow) });
    },
  });

  registerOwnTool(pi, {
    name: "task_get",
    label: "Task",
    parameters: Type.Object({ id: Type.String() }),
    outputSchema: Type.Object({ task: TASK_SCHEMA, events: Type.Array(EVENT_SCHEMA) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      return result({ task: taskView(require(params.id)), events: journal.list({ task: params.id }).map(eventView) });
    },
  });

  registerOwnTool(pi, {
    name: "task_send",
    label: "Write to task",
    parameters: Type.Object({ id: Type.String(), text: Type.String() }),
    outputSchema: Type.Object({ task: TASK_SCHEMA }) as TSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      const task = require(params.id);
      switch (task.kind) {
        case "command":
          commands.send(task.id, params.text);
          break;
        case "subagent":
          await subagents.send(task.id, params.text, "agent");
          break;
        default:
          throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
      }
      return result({ task: taskView(require(params.id)) });
    },
  });

  registerOwnTool(pi, {
    name: "task_stop",
    label: "Stop task",
    parameters: Type.Object({ id: Type.String() }),
    outputSchema: Type.Object({ task: TASK_SCHEMA }) as TSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      const task = require(params.id);
      switch (task.kind) {
        case "command":
          return result({ task: taskView(commands.stop(task.id, "model")) });
        case "subagent":
          return result({ task: taskView(await subagents.stop(task.id, "model")) });
        default:
          throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
      }
    },
  });

  registerOwnTool(pi, {
    name: "task_handle_result_in_plan",
    label: "Handle result in PLAN",
    parameters: Type.Object({ id: Type.String() }),
    outputSchema: Type.Object({ task: TASK_SCHEMA }) as TSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params) {
      const task = require(params.id);
      if (task.endedAt !== undefined) {
        throw new Error(`${task.id} has ended: its end is told already`);
      } else if (task.resultMode === "plan") {
        return result({ task: taskView(task), note: `${task.id}'s end is handled in PLAN already` });
      } else {
        switch (task.kind) {
          case "command":
            return result({ task: taskView(commands.handleResultIn(task.id, "plan")) });
          case "subagent":
            return result({ task: taskView(subagents.handleResultIn(task.id, "plan")) });
          default:
            throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
        }
      }
    },
  });

  registerOwnTool(pi, {
    name: "task_output",
    label: "Task output",
    parameters: Type.Object({
      id: Type.String(),
      offset: Type.Optional(Type.Number()),
      tail_lines: Type.Optional(Type.Number()),
      grep: Type.Optional(Type.String()),
    }),
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      const task = require(params.id);
      if (task.kind !== "command") {
        throw new Error(`${task.id} is a subagent's task: its result is its report (task_get { id: "${task.id}" })`);
      } else {
        // the block its events tell, as it is now; asked for lines, they come from its whole log
        const block = commands.has(task.id) ? commands.block(task.id) : (journal.list({ task: task.id }).at(-1)?.text ?? `${task.id}: ${task.state}`);
        if (params.offset === undefined && params.tail_lines === undefined && params.grep === undefined) {
          return { content: [{ type: "text", text: block }], details: { id: task.id } as { id: string; next?: number } };
        } else {
          const read = await readLog(task.facts.log, {
            offset: params.offset,
            tailLines: params.offset === undefined ? params.tail_lines : undefined,
            grep: params.grep !== undefined ? regex(params.grep) : undefined,
          });
          const head = block.split("\n\n")[0] ?? block;
          const text = `${head}\nread: ${params.grep !== undefined ? `the lines matching ${params.grep}` : params.offset !== undefined ? `from offset ${params.offset}` : `the last ${params.tail_lines} lines`} · next offset: ${read.next}\n\n${read.text}`;
          return { content: [{ type: "text", text }], details: { id: task.id, next: read.next } };
        }
      }
    },
  });

  registerOwnTool(pi, {
    name: "event_list",
    label: "Events",
    parameters: Type.Object({
      since: Type.Optional(Type.String()),
      source: Type.Optional(Type.String()),
      task: Type.Optional(Type.String()),
    }),
    outputSchema: Type.Object({ events: Type.Array(EVENT_ROW_SCHEMA) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      return result({ events: journal.list({ ...(params.since !== undefined ? { since: params.since } : {}), ...(params.source !== undefined ? { source: params.source } : {}), ...(params.task !== undefined ? { task: params.task } : {}) }).map(eventRow) });
    },
  });

  registerOwnTool(pi, {
    name: "event_get",
    label: "Event",
    parameters: Type.Object({ id: Type.String() }),
    outputSchema: Type.Object({ event: EVENT_SCHEMA }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      const event = journal.get(params.id);
      if (event === undefined) {
        throw new Error(`no event ${params.id}: event_list lists the events of this session`);
      } else {
        return result({ event: eventView(event) });
      }
    },
  });

  // the operator's: the same objects, whole, grey in the transcript (an entry: never in the model's context)
  pi.registerCommand("task-list", {
    description: "The session's tasks with their events (grey, not for the model)",
    handler: async () => {
      const text = toYaml({ tasks: book.list().map((task) => ({ task: taskView(task), events: journal.list({ task: task.id }).map(eventView) })) });
      pi.appendEntry(STATUS_ENTRY, writeEntry(ENTRY_TYPES.status, { command: "/task-list", text }));
    },
  });
  pi.registerCommand("event-list", {
    description: "The session's journal of events (grey, not for the model)",
    handler: async () => {
      pi.appendEntry(STATUS_ENTRY, writeEntry(ENTRY_TYPES.status, { command: "/event-list", text: toYaml({ events: journal.list({}).map(eventView) }) }));
    },
  });
  pi.registerCommand("background", {
    description:
      "Move what the model waits for into the background: the running bash calls (each goes on as a task) and the subagent in the foreground (or the one named: /background t3); the call ends, the work goes on, its end is told",
    handler: async (args, ctx) => {
      const id = args.trim();
      const named = id !== "" ? require(id) : undefined;
      const moved: string[] = [];
      for (const task of named !== undefined ? (named.kind === "subagent" ? [named] : []) : subagents.awaited()) {
        await subagents.toBackground(task.id);
        moved.push(task.id);
      }
      if (named === undefined) {
        moved.push(...(await deps.bashCalls.handOverAll()));
      } else {
        // a subagent named: only it
      }
      ctx.ui.notify(moved.length > 0 ? `moved to the background: ${moved.join(", ")}` : "nothing runs in the foreground", moved.length > 0 ? "info" : "warning");
    },
  });
}
