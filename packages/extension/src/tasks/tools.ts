// The model's tools for the session's tasks and journal, and the operator's commands that show
// them. One tool starts a task of either kind (`task_start`: a command or a subagent); the others
// act on a task by its id or read the journal. Every result is a typed object (structuredContent:
// what codemode scripts get) and the same object as YAML text (what the model reads). The rules of
// their use are prompt.yaml's (`tool_guidelines.task_start`).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { Type, type TSchema } from "typebox";
import { isRunMode } from "#protocol/modes.ts";
import type { RunMode } from "#protocol/state.ts";
import { eventForModel, STATUS_ENTRY, taskForModel, type HarnessEvent, type Task } from "#protocol/tasks.ts";
import { scratchWorkspaceRoot } from "../core/authorize.ts";
import { interruptedError, type Interrupts } from "../core/interrupts.ts";
import { toYaml } from "../core/yaml.ts";
import { commandEnv, commandLogDir } from "../tools/run.ts";
import { shellLaunch } from "../tools/shell.ts";
import type { Commands, WaitOutcome } from "./command.ts";
import type { Journal } from "./journal.ts";
import { readLog } from "./log-read.ts";
import type { Subagents, SubagentWaitOutcome } from "./subagent.ts";
import type { TaskBook } from "./tasks.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";

/** A wait without its own timeout, in seconds. */
const DEFAULT_WAIT_S = 600;

const MODE = Type.Union([Type.Literal("plan"), Type.Literal("build"), Type.Literal("simple")]);

const TASK_SCHEMA = Type.Object(
  {
    id: Type.String({ description: "t1, t2, …" }),
    kind: Type.Union([Type.Literal("command"), Type.Literal("subagent")]),
    name: Type.Optional(Type.String()),
    title: Type.String(),
    state: Type.Union([Type.Literal("running"), Type.Literal("waiting"), Type.Literal("done"), Type.Literal("failed"), Type.Literal("stopped")]),
    result: Type.String({ description: "The state in words: done (exit 0), failed (exit 1), stopped by you, …" }),
    started: Type.String({ description: "ISO 8601" }),
    seconds: Type.Number({ description: "How long it runs or ran" }),
    resultMode: Type.Optional(MODE),
    facts: Type.Record(Type.String(), Type.Unknown(), {
      description:
        "command: command, cwd, log (combined.log), outputBytes, outputLines, stdoutLog, stdoutBytes, stdoutLines, stderrLog, stderrBytes, stderrLines, exitCode?, signal?; subagent: session, model?, mode, costUsd, files, report? (its last answer)",
    }),
  },
  { description: "A task" },
);

const EVENT_SCHEMA = Type.Object(
  {
    id: Type.String({ description: "e1, e2, …" }),
    at: Type.String({ description: "ISO 8601" }),
    source: Type.String({ description: "task, or the extension that sent it" }),
    text: Type.String(),
    facts: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    task: Type.Optional(TASK_SCHEMA),
  },
  { description: "An event of the session's journal" },
);

const TASK_RESULT_SCHEMA = Type.Object({
  task: TASK_SCHEMA,
  wait: Type.Optional(Type.String({ description: "How the wait ended: ended, matched, timed out (the task goes on), ended by the operator (the task goes on), moved to the background" })),
  line: Type.Optional(Type.String({ description: "The line the wait's pattern matched" })),
  event: Type.Optional(EVENT_SCHEMA),
});

export type TaskToolsDeps = {
  book: TaskBook;
  journal: Journal;
  commands: Commands;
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
      throw new Error(`no task ${id}: task_status lists the tasks of this session`);
    } else {
      return task;
    }
  };

  /** The event of a task's end the wait took, or its last one when it had ended before. */
  const endEvent = (task: Task, event: HarnessEvent | undefined): HarnessEvent | undefined => event ?? journal.list({ task: task.id }).at(-1);

  const commandWait = (outcome: WaitOutcome, reason: string | undefined): Record<string, unknown> => {
    switch (outcome.kind) {
      case "exit": {
        const event = endEvent(outcome.task, outcome.event);
        return { task: taskView(outcome.task), wait: "ended", ...(event !== undefined ? { event: eventView(event) } : {}) };
      }
      case "pattern":
        return { task: taskView(outcome.task), wait: "matched", line: outcome.line };
      case "timeout":
        return { task: taskView(outcome.task), wait: "timed out (the task goes on; its end will be told)" };
      case "aborted":
        return { task: taskView(outcome.task), wait: `ended by the operator: ${reason ?? "the call was stopped"} (the task goes on; its end will be told)` };
      default:
        throw new Error(`unknown wait outcome: ${JSON.stringify(outcome satisfies never)}`);
    }
  };

  const subagentWait = (outcome: SubagentWaitOutcome, reason: string | undefined): Record<string, unknown> => {
    switch (outcome.kind) {
      case "exit": {
        const event = endEvent(outcome.task, outcome.event);
        return { task: taskView(outcome.task), wait: "ended", ...(event !== undefined ? { event: eventView(event) } : {}) };
      }
      case "timeout":
        return { task: taskView(outcome.task), wait: "timed out (the task goes on in the background; its end will be told)" };
      case "aborted":
        return { task: taskView(outcome.task), wait: `ended by the operator: ${reason ?? "the call was stopped"} (the task goes on in the background; its end will be told)` };
      case "moved":
        return { task: taskView(outcome.task), wait: "moved to the background by the operator (its end will be told)" };
      default:
        throw new Error(`unknown wait outcome: ${JSON.stringify(outcome satisfies never)}`);
    }
  };

  /**
   * Waits for a subagent's task (`begin`: a task just started begins once the wait is in place); a
   * wait that ends before the task does leaves it in the background.
   */
  const waitSubagent = async (id: string, timeoutMs: number | undefined, toolCallId: string, signal: AbortSignal | undefined, begin: boolean): Promise<Record<string, unknown>> => {
    const interrupt = interrupts.register(toolCallId, "wait");
    try {
      const waiting = subagents.wait(id, timeoutMs, signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal);
      if (begin) {
        await subagents.begin(id);
      } else {
        // a task running already
      }
      const outcome = await waiting;
      if (outcome.kind === "timeout" || outcome.kind === "aborted") {
        await subagents.toBackground(id);
      } else {
        // it ended, or the operator moved it
      }
      return subagentWait(outcome, interrupt.reason());
    } finally {
      interrupts.release(toolCallId);
    }
  };

  const waitCommand = async (id: string, condition: { pattern?: RegExp; timeoutMs: number }, toolCallId: string, signal: AbortSignal | undefined): Promise<Record<string, unknown>> => {
    const interrupt = interrupts.register(toolCallId, "wait");
    try {
      const outcome = await commands.wait(id, condition, signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal);
      return commandWait(outcome, interrupt.reason());
    } catch (error) {
      throw interruptedError(error, interrupt.reason());
    } finally {
      interrupts.release(toolCallId);
    }
  };

  pi.registerTool({
    name: "task_start",
    label: "Start task",
    description:
      "Start a task: `command` (a shell command in its own process group with the session's environment and secrets; its output goes into a directory of its own, like bash's: `stdout.log`, `stderr.log`, `combined.log`; its end event gives the exit status, each stream's size and the logs, plus the output itself when the combined output is at most 100 lines and 12 KB) or `subagent` (a task for a named subagent: a session like yours, on the same hub, that sees nothing of this conversation). Exactly one of the two. Returns the task; with `wait` (or a subagent in the `foreground`), after its end.",
    promptSnippet: "Start a task: a command (builds, test suites, installs, deploys, servers, watchers) or a subagent",
    parameters: Type.Object({
      command: Type.Optional(
        Type.Object({
          command: Type.String({ description: "The shell command" }),
          cwd: Type.Optional(Type.String({ description: "Working directory, relative to the session cwd" })),
          name: Type.Optional(Type.String({ description: "A short name shown to the operator" })),
          watch: Type.Optional(Type.Array(Type.String(), { description: "Regular expressions: a matching output line is an event, once each" })),
        }),
      ),
      subagent: Type.Optional(
        Type.Object({
          name: Type.String({ description: "The subagent's short name (lowercase letters, digits, dashes; at most 20): the operator sees @name; a later task of the same name continues its session" }),
          prompt: Type.String({ description: "The whole task: the subagent sees nothing of this conversation" }),
          cwd: Type.String({ description: "Its working directory: absolute, or relative to the session cwd (`.` is it); a later task of the same name names the same one" }),
          fork: Type.Optional(Type.String({ description: "The name of an earlier subagent of this session whose history the new one starts with, in its own cwd; that one goes on unchanged" })),
          model: Type.Optional(Type.String({ description: "A model reference (provider/family[:thinking]); yours when absent" })),
          mode: Type.Union([Type.Literal("plan"), Type.Literal("build"), Type.Literal("simple")], {
            description: "The mode its own work runs in, whatever yours: build when it is to make changes (they still ask the operator), plan for investigation, review or a plan",
          }),
          foreground: Type.Optional(Type.Boolean({ description: "Only when the operator asks for it: its transcript is drawn in this session's, and the call waits for its end" })),
        }),
      ),
      wait: Type.Optional(
        Type.Object(
          {
            timeout_s: Type.Optional(Type.Number({ description: `The longest wait, in seconds (${DEFAULT_WAIT_S} when absent)` })),
            pattern: Type.Optional(Type.String({ description: "A command's output line to wait for (a regular expression)" })),
          },
          { description: "Wait for the task's end (or a command's line), or the timeout, whichever comes first" },
        ),
      ),
    }),
    outputSchema: TASK_RESULT_SCHEMA as TSchema,
    executionMode: "sequential",
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      // its end is handled in the mode of this run, never in a higher one
      const resultMode = deps.mode();
      if ((params.command === undefined) === (params.subagent === undefined)) {
        throw new Error("task_start takes exactly one of `command` and `subagent`");
      } else if (params.command !== undefined) {
        const workspace = await scratchWorkspaceRoot(ctx);
        const task = commands.start({
          command: params.command.command,
          cwd: resolve(ctx.cwd, params.command.cwd ?? "."),
          shell: shellLaunch(ctx.cwd, deps.agentDir),
          ...(params.command.name !== undefined ? { name: params.command.name } : {}),
          resultMode,
          env: commandEnv(ctx, deps.agentDir),
          logDir: commandLogDir(workspace, "tasks", toolCallId),
          watch: (params.command.watch ?? []).map(regex),
        });
        if (params.wait !== undefined) {
          const pattern = params.wait.pattern !== undefined ? regex(params.wait.pattern) : undefined;
          return result(await waitCommand(task.id, { ...(pattern !== undefined ? { pattern } : {}), timeoutMs: (params.wait.timeout_s ?? DEFAULT_WAIT_S) * 1000 }, toolCallId, signal));
        } else {
          return result({ task: taskView(task) });
        }
      } else if (deps.subagent) {
        throw new Error("a subagent starts no subagents of its own");
      } else if (params.wait?.pattern !== undefined) {
        throw new Error("wait.pattern is a command's: a subagent's task is waited for to its end");
      } else {
        const options = params.subagent;
        if (options === undefined) {
          throw new Error("task_start takes exactly one of `command` and `subagent`");
        } else {
          const mode: unknown = options.mode;
          if (!isRunMode(mode)) {
            throw new Error("subagent.mode: plan, build or simple — the mode its own work runs in");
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
            wait: params.wait !== undefined || foreground,
            foreground,
            pi,
            ctx,
          });
          if (foreground) {
            // the operator's: until its end; "/-" stops it, /background moves it
            const interrupt = interrupts.register(toolCallId, "work");
            const aborted = signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal;
            try {
              const waiting = subagents.wait(task.id, undefined, aborted);
              await subagents.begin(task.id);
              const outcome = await waiting;
              if (outcome.kind === "aborted") {
                await subagents.stop(task.id, "operator");
                const ended = await subagents.wait(task.id, undefined);
                throw interruptedError(new Error(toYaml(subagentWait(ended, undefined))), interrupt.reason());
              } else {
                // its transcript is drawn below the call: the row shows the call alone (presentation/task.ts)
                const shown = result(subagentWait(outcome, undefined));
                return outcome.kind === "exit" ? { ...shown, details: { ...shown.details, foreground: true } } : shown;
              }
            } finally {
              interrupts.release(toolCallId);
            }
          } else if (params.wait !== undefined) {
            return result(await waitSubagent(task.id, (params.wait.timeout_s ?? DEFAULT_WAIT_S) * 1000, toolCallId, signal, true));
          } else {
            await subagents.begin(task.id);
            return result({ task: taskView(task) });
          }
        }
      }
    },
  });

  pi.registerTool({
    name: "task_status",
    label: "Task status",
    description: "The session's tasks, the newest first; with `id`, that task and its events.",
    promptSnippet: "List the session's tasks, or show one with its events",
    parameters: Type.Object({ id: Type.Optional(Type.String({ description: "A task's id (t3)" })) }),
    outputSchema: Type.Object({ tasks: Type.Optional(Type.Array(TASK_SCHEMA)), task: Type.Optional(TASK_SCHEMA), events: Type.Optional(Type.Array(EVENT_SCHEMA)) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      if (params.id !== undefined) {
        return result({ task: taskView(require(params.id)), events: journal.list({ task: params.id }).map(eventView) });
      } else {
        return result({ tasks: book.list().map(taskView) });
      }
    },
  });

  pi.registerTool({
    name: "task_wait",
    label: "Wait for task",
    description: "Wait for a task's end (or a command's output line), or the timeout, whichever comes first. The operator's message ends the wait; the task goes on.",
    promptSnippet: "Wait for a task's end",
    parameters: Type.Object({
      id: Type.String(),
      timeout_s: Type.Number({ description: "The longest wait, in seconds" }),
      pattern: Type.Optional(Type.String({ description: "A command's output line to wait for (a regular expression)" })),
    }),
    outputSchema: TASK_RESULT_SCHEMA as TSchema,
    executionMode: "sequential",
    async execute(toolCallId, params, signal) {
      const task = require(params.id);
      switch (task.kind) {
        case "command": {
          const pattern = params.pattern !== undefined ? regex(params.pattern) : undefined;
          return result(await waitCommand(task.id, { ...(pattern !== undefined ? { pattern } : {}), timeoutMs: params.timeout_s * 1000 }, toolCallId, signal));
        }
        case "subagent":
          if (params.pattern !== undefined) {
            throw new Error("pattern is a command's: a subagent's task is waited for to its end");
          } else {
            return result(await waitSubagent(task.id, params.timeout_s * 1000, toolCallId, signal, false));
          }
        default:
          throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
      }
    },
  });

  pi.registerTool({
    name: "task_send",
    label: "Write to task",
    description: "Text for a running task: a command's stdin as given (add \\n for a line), a subagent's next message.",
    promptSnippet: "Write to a running task",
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

  pi.registerTool({
    name: "task_stop",
    label: "Stop task",
    description: "Stop a running task: a command's process group (SIGTERM, SIGKILL after 5 s), a subagent's run. Its end comes as its event.",
    promptSnippet: "Stop a running task",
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

  pi.registerTool({
    name: "task_handle_result_in_plan",
    label: "Handle result in PLAN",
    description:
      "The operator asked you not to act on a running task's result: its end is handled in PLAN — reported, not acted on — whatever mode it was started in.",
    promptSnippet: "Handle a running task's result in PLAN",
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

  pi.registerTool({
    name: "task_output",
    label: "Task output",
    description:
      "Read a command task's output, running or ended: `stream` combined (default), stdout or stderr; from a byte offset (`next` continues; a page of whole lines), the last lines (50 when nothing else is asked), or the lines matching a pattern. A subagent's result is its report (task_status).",
    promptSnippet: "Read a command task's output",
    parameters: Type.Object({
      id: Type.String(),
      stream: Type.Optional(Type.Union([Type.Literal("combined"), Type.Literal("stdout"), Type.Literal("stderr")])),
      offset: Type.Optional(Type.Number({ description: "A byte offset: the `next` of the previous read continues" })),
      tail_lines: Type.Optional(Type.Number()),
      grep: Type.Optional(Type.String({ description: "A regular expression: only the lines that match" })),
    }),
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      const task = require(params.id);
      if (task.kind !== "command") {
        throw new Error(`${task.id} is a subagent's task: its result is its report (task_status { id: "${task.id}" })`);
      } else {
        const stream = params.stream ?? "combined";
        const path = stream === "combined" ? task.facts.log : stream === "stdout" ? task.facts.stdoutLog : task.facts.stderrLog;
        if (path === undefined) {
          throw new Error(`${task.id} kept only its combined log: read it with stream "combined"`);
        } else {
          const read = await readLog(path, {
            offset: params.offset,
            tailLines: params.offset === undefined ? (params.tail_lines ?? (params.grep === undefined ? 50 : undefined)) : undefined,
            grep: params.grep !== undefined ? regex(params.grep) : undefined,
          });
          return { content: [{ type: "text", text: `${read.text}\n[${stream}: ${path} · next offset: ${read.next}]` }], details: { id: task.id, stream, next: read.next } };
        }
      }
    },
  });

  pi.registerTool({
    name: "event_list",
    label: "Events",
    description: "The session's journal in order: tasks' events and extensions'. `since`: from an event on (its id, e12, or an ISO time); `source`: task or an extension's name; `task`: a task's id.",
    promptSnippet: "Read the session's journal of events",
    parameters: Type.Object({
      since: Type.Optional(Type.String()),
      source: Type.Optional(Type.String()),
      task: Type.Optional(Type.String()),
    }),
    outputSchema: Type.Object({ events: Type.Array(EVENT_SCHEMA) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      return result({ events: journal.list({ ...(params.since !== undefined ? { since: params.since } : {}), ...(params.source !== undefined ? { source: params.source } : {}), ...(params.task !== undefined ? { task: params.task } : {}) }).map(eventView) });
    },
  });

  // the operator's: the same objects, whole, grey in the transcript (an entry: never in the model's context)
  pi.registerCommand("task-status", {
    description: "The session's tasks with their events (grey, not for the model)",
    handler: async () => {
      const text = toYaml({ tasks: book.list().map((task) => ({ task: taskView(task), events: journal.list({ task: task.id }).map(eventView) })) });
      pi.appendEntry(STATUS_ENTRY, writeEntry(ENTRY_TYPES.status, { command: "/task-status", text }));
    },
  });
  pi.registerCommand("event-list", {
    description: "The session's journal of events (grey, not for the model)",
    handler: async () => {
      pi.appendEntry(STATUS_ENTRY, writeEntry(ENTRY_TYPES.status, { command: "/event-list", text: toYaml({ events: journal.list({}).map(eventView) }) }));
    },
  });
  pi.registerCommand("background", {
    description: "Move the tasks the model waits for (or the one named: /background t3) into the background: the wait ends, the task goes on, its end is told",
    handler: async (args, ctx) => {
      const id = args.trim();
      const named = id !== "" ? require(id) : undefined;
      const moved: string[] = [];
      for (const task of named !== undefined ? (named.kind === "subagent" ? [named] : []) : subagents.awaited()) {
        await subagents.toBackground(task.id);
        moved.push(task.id);
      }
      if (named === undefined || named.kind === "command") {
        const ended = interrupts.endWaits("the operator moved it to the background");
        moved.push(...(ended > 0 ? [`${ended} wait(s)`] : []));
      } else {
        // a subagent's task: moved above
      }
      ctx.ui.notify(moved.length > 0 ? `moved to the background: ${moved.join(", ")}` : "nothing is waited for", moved.length > 0 ? "info" : "warning");
    },
  });
}
