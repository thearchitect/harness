// The model's tools for the session's tasks and journal, the hub's other sessions, and the
// operator's commands that show them. One tool starts a task (`task_start`: a command, a session —
// a subagent's task, or a session of the workspace that is no task — or a timer); the others act on a
// task by its reference or read a journal. Every session of the hub reads alike, live or stored,
// this one or another (sessions.ts; references: refs.ts), and any of them takes a message
// (`task_send`), marked with the session that wrote it. A list is of rows (`task_list`,
// `event_list`, `session_list`, `transcript_list`: what tells them apart), its items are got whole by
// reference (`task_get`, `event_get`, `transcript_get`): a list that grows with the session never
// floods the model's context. Every result is a typed object (structuredContent: what codemode
// scripts get) and the same object as YAML text (what the model reads). Their texts, the rules of
// their use among them, are the instruction sets' (`tools.task_*`, `tools.event_*`,
// `tools.session_list`, `tools.transcript_*`).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { Type, type TSchema } from "typebox";
import { isRunMode } from "#protocol/modes.ts";
import type { RunMode } from "#protocol/state.ts";
import { eventForModel, eventRow, STATUS_ENTRY, taskForModel, taskRow, type HarnessEvent, type Task } from "#protocol/tasks.ts";
import { OUTPUT_CHANNELS, type CommandOutputReader, type CommandRow } from "#store/command-output.ts";
import { bracketedPaste, encodeKey, keyFromName } from "#terminal/keys.ts";
import { encodeMouse, type MouseAction, type MouseButton } from "#terminal/mouse.ts";
import { SETTLED_MS } from "#terminal/stream.ts";
import { replayTerminal, screenPicture, screenPlain, screenView, TTY_DEFAULT, type TtyRun } from "./tty.ts";
import { scratchWorkspaceRoot } from "../core/authorize.ts";
import { interruptedError, type Interrupts } from "../core/interrupts.ts";
import { named, optional } from "../core/schema-texts.ts";
import { registerOwnTool } from "../core/tool-texts.ts";
import { toYaml, yamlOr } from "../core/yaml.ts";
import { commandEnv, prepareRun } from "../tools/run.ts";
import { countsView, OUTPUT_VIEW_SCHEMA } from "../tools/output-view.ts";
import { sessionSecrets } from "../tools/secrets.ts";
import { shellLaunch } from "../tools/shell.ts";
import { endFields, type Commands } from "./command.ts";
import { channelsOf, CONTEXT_LINES_MAX, numbered, regexOf, rowFields, safe as safeName, searchSession, selected, selection, storedLines, terminalLines, writtenFile, type OutputGetParams } from "./output-get.ts";
import type { OutputStores } from "./output-stores.ts";
import type { BashCalls } from "../tools/builtins.ts";
import type { Journal } from "./journal.ts";
import type { Subagents, SubagentWaitOutcome } from "./subagent.ts";
import type { TaskBook } from "./tasks.ts";
import type { Timers } from "./timer.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import type { SentFrom } from "#protocol/entry-types.ts";
import { taskLabel } from "#protocol/tasks.ts";
import type { HubRequests } from "../host.ts";
import { filteredEvents } from "./journal.ts";
import { isTaskId, parseItemRef } from "./refs.ts";
import { HubSessions, running, type HubSession, type JournalWork } from "./sessions.ts";
import { DEFAULT_KINDS, entryRows, entryWhole, ROW_KINDS, type RowKind, type TranscriptRow } from "./transcript-rows.ts";
import { startWorkspaceSession } from "./workspace-session.ts";

const MODE = Type.Union([Type.Literal("plan"), Type.Literal("build")]);

/** A task's state as the model reads it (protocol tasks.ts `modelState`). */
const TASK_STATE = Type.Union([Type.Literal("running"), Type.Literal("waiting"), Type.Literal("done"), Type.Literal("failed"), Type.Literal("stopped"), Type.Literal("timed-out")]);

// shared by the tools' results: their texts are the instruction set's `schemas.task` and `schemas.event`
const TASK_SCHEMA = named(
  "task",
  Type.Object({
    id: Type.String(),
    kind: Type.Union([Type.Literal("command"), Type.Literal("subagent"), Type.Literal("timer")]),
    name: Type.Optional(Type.String()),
    title: Type.String(),
    state: TASK_STATE,
    stopped_by: Type.Optional(Type.Union([Type.Literal("operator"), Type.Literal("you"), Type.Literal("session-end"), Type.Literal("agent-that-gave-the-work")])),
    note: Type.Optional(Type.String()),
    start_time: Type.String(),
    wall_time_seconds: Type.Number({ minimum: 0 }),
    result_mode: MODE,
    facts: Type.Record(Type.String(), Type.Unknown()),
  }),
);

const EVENT_SCHEMA = named(
  "event",
  Type.Object({
    id: Type.String(),
    time: Type.String(),
    source: Type.String(),
    text: Type.String(),
    output: optional(OUTPUT_VIEW_SCHEMA),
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
    state: TASK_STATE,
  }),
);

const EVENT_ROW_SCHEMA = named(
  "event_row",
  Type.Object({
    id: Type.String(),
    time: Type.String(),
    source: Type.String(),
    task: Type.Optional(Type.String()),
  }),
);

// a session the tools name: its texts are the instruction set's `schemas.session_ref`
const SESSION_REF_SCHEMA = named(
  "session_ref",
  Type.Object({
    id: Type.String(),
    name: Type.Optional(Type.String()),
    cwd: Type.Optional(Type.String()),
  }),
);

// the rows of the hub's sessions and of a transcript: their texts are `schemas.session_row` and `schemas.transcript_row`
const SESSION_ROW_SCHEMA = named(
  "session_row",
  Type.Object({
    id: Type.String(),
    name: Type.Optional(Type.String()),
    cwd: Type.String(),
    modified_time: Type.String(),
    agent_working: Type.Boolean(),
    parent_session: Type.Optional(Type.String()),
  }),
);

const TRANSCRIPT_ROW_SCHEMA = named(
  "transcript_row",
  Type.Object({
    entry_number: Type.Integer({ minimum: 1 }),
    time: Type.String(),
    kind: Type.String(),
    text: Type.String(),
  }),
);

const TASK_RESULT_SCHEMA = Type.Object({
  task: optional(TASK_SCHEMA),
  foreground_end: Type.Optional(Type.Union([Type.Literal("its-end"), Type.Literal("moved-to-the-background-by-the-operator")])),
  event: optional(EVENT_SCHEMA),
  session: optional(SESSION_REF_SCHEMA),
});

/** Rows a list answers with when it names no limit, and at most. */
const LIST_ROWS = 50;
const LIST_ROWS_MAX = 200;

/** Entries of a journal read at once while a transcript's rows are collected. */
const TRANSCRIPT_WINDOW = 500;

export type TaskToolsDeps = {
  book: TaskBook;
  journal: Journal;
  commands: Commands;
  timers: Timers;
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
  /** The agent's hub: the sessions it reads, writes to and starts. */
  hub: HubRequests;
  /** The machine the operator writes from, as this session knows it: a session it writes to or starts takes it. */
  operatorMachine: () => string | undefined;
  /** The name this session signs its messages to other sessions with. */
  senderName: (ctx: ExtensionContext) => string;
  /** The sessions' stores of output: output_get reads them, this session's commands write theirs. */
  outputs: OutputStores;
};

/** What task_send gives a task in a terminal. */
type TtySendParams = {
  text?: string | undefined;
  keys?: string[] | undefined;
  mouse?: { action: MouseAction["kind"]; cell: number[]; button?: MouseButton | "up" | "down" | undefined; modifier_keys?: ("shift" | "alt" | "ctrl")[] | undefined } | undefined;
  resize?: { columns: number; rows: number } | undefined;
};

/** The text of a message, a command's stdin: required where no keys go. */
function needText(text: string | undefined): string {
  if (text === undefined) {
    throw new Error("text: what it is sent");
  } else {
    return text;
  }
}

/** The bytes of one action of the pointer in the program's modes; one it did not ask for is refused, saying why. */
function mouseBytes(mouse: NonNullable<TtySendParams["mouse"]>, run: TtyRun): string {
  const [col, row] = mouse.cell;
  const mods = { shift: mouse.modifier_keys?.includes("shift") === true, alt: mouse.modifier_keys?.includes("alt") === true, ctrl: mouse.modifier_keys?.includes("ctrl") === true };
  const button = mouse.button;
  let action: MouseAction;
  if (mouse.action === "scroll") {
    action = { kind: "scroll", col, row, direction: button === "up" ? "up" : "down", mods };
  } else if (button === "up" || button === "down") {
    throw new Error(`mouse.button: ${button} is a scroll's; a ${mouse.action} takes left, middle or right`);
  } else {
    action = { kind: mouse.action, col, row, ...(button !== undefined ? { button } : {}), mods };
  }
  if (col > run.screen.cols || row > run.screen.rows) {
    throw new Error(`mouse.cell: ${col},${row} is outside the screen (${run.screen.cols}x${run.screen.rows})`);
  } else {
    const encoded = encodeMouse(action, run.screen.mouseModes);
    if ("refused" in encoded) {
      throw new Error(`mouse: ${encoded.refused}`);
    } else {
      return encoded.bytes;
    }
  }
}

function regex(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch (error) {
    throw new Error(`not a regular expression: ${pattern} (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** A typed result: the object for scripts, its YAML for the model; `empty`: the sentence when nothing of it is left (an empty list). */
function result(value: Record<string, unknown>, empty?: string): { content: { type: "text"; text: string }[]; details: Record<string, unknown>; structuredContent: never } {
  const text = empty !== undefined ? yamlOr(value, empty) : toYaml(value);
  return { content: [{ type: "text", text }], details: value, structuredContent: value as never };
}

function taskView(task: Task): Record<string, unknown> {
  return taskForModel(task, Date.now());
}

function eventView(event: HarnessEvent): Record<string, unknown> {
  return eventForModel(event, Date.now());
}

/** A date and time of ISO 8601: with seconds or without, with an offset (`Z`, `+02:00`) or without (local). */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/;

/** What a timer takes: its time and its message; nothing else. */
const TIMER_FIELDS = new Set(["at_time", "in_seconds", "message"]);

/** A moment in ISO 8601 in this machine's time zone, with its offset: `2027-01-02T09:00:00+01:00`. */
export function localIso(ms: number): string {
  const moment = new Date(ms);
  const two = (value: number): string => String(Math.floor(Math.abs(value))).padStart(2, "0");
  const offset = -moment.getTimezoneOffset();
  const zone = `${offset >= 0 ? "+" : "-"}${two(offset / 60)}:${two(offset % 60)}`;
  return `${moment.getFullYear()}-${two(moment.getMonth() + 1)}-${two(moment.getDate())}T${two(moment.getHours())}:${two(moment.getMinutes())}:${two(moment.getSeconds())}${zone}`;
}

/**
 * When a timer ends (epoch ms), from its `at_time` (ISO 8601; no offset: this machine's time zone, as
 * ECMAScript reads a date and time without one) or its `in_seconds` from `now`; refused, saying why.
 */
export function timerTime(timer: { at_time?: unknown; in_seconds?: unknown; message?: unknown; [field: string]: unknown }, now: number): number {
  const others = Object.keys(timer).filter((field) => !TIMER_FIELDS.has(field));
  if (others.length > 0) {
    throw new Error(`timer.${others.join(", timer.")}: a timer has none — it ends at its time; task_stop cancels it`);
  } else if ((timer.at_time === undefined) === (timer.in_seconds === undefined)) {
    throw new Error("timer: exactly one of `at_time` (a date and time, ISO 8601) and `in_seconds` (seconds from now)");
  } else if (typeof timer.message !== "string" || timer.message.trim() === "") {
    throw new Error("timer.message: what you are to do when it ends — it cannot be empty");
  } else if (timer.in_seconds !== undefined) {
    if (typeof timer.in_seconds !== "number" || !Number.isFinite(timer.in_seconds) || timer.in_seconds < 1) {
      throw new Error(`timer.in_seconds: seconds from now, 1 or more, not ${JSON.stringify(timer.in_seconds)}`);
    } else {
      return now + Math.round(timer.in_seconds * 1000);
    }
  } else {
    const at = typeof timer.at_time === "string" && ISO_DATE_TIME.test(timer.at_time) ? Date.parse(timer.at_time) : Number.NaN;
    if (Number.isNaN(at)) {
      throw new Error(`timer.at_time: a date and time in ISO 8601 (2027-01-02T09:00, with an offset or without: then the hub machine's time zone), not ${JSON.stringify(timer.at_time)}`);
    } else if (at <= now) {
      throw new Error(`timer.at_time: ${String(timer.at_time)} is past — it is ${localIso(now)} on the hub's machine`);
    } else {
      return at;
    }
  }
}

export function registerTaskTools(pi: ExtensionAPI, deps: TaskToolsDeps): void {
  const { book, journal, commands, timers, subagents, interrupts } = deps;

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
        return { task: taskView(outcome.task), foreground_end: "its-end", ...(event !== undefined ? { event: eventView(event) } : {}) };
      }
      case "moved":
        // its end will be told
        return { task: taskView(outcome.task), foreground_end: "moved-to-the-background-by-the-operator" };
      case "aborted":
      case "timeout":
        throw new Error(`a run in the foreground ends by its end or the operator's move: not by ${outcome.kind}`);
      default:
        throw new Error(`unknown wait outcome: ${JSON.stringify(outcome satisfies never)}`);
    }
  };

  const sessions = new HubSessions(deps.hub);

  /** The session one of this session's subagents' tasks names (`t3`); undefined for any other reference. */
  const subagentSession = (ref: string): string | undefined => {
    if (!isTaskId(ref)) {
      return undefined;
    } else {
      const task = require(ref);
      if (task.kind !== "subagent") {
        throw new Error(`${ref} is a ${task.kind}: a session is named by its id, or by its subagent's task`);
      } else {
        return task.facts.session;
      }
    }
  };

  /** The session a reference names: this one (`own`), or another of the hub. */
  const locateSession = async (ref: string, ctx: ExtensionContext): Promise<{ own: true } | { own: false; session: HubSession }> => {
    const session = await sessions.find(ref, subagentSession);
    return session.id === ctx.sessionManager.getSessionId() ? { own: true } : { own: false, session };
  };

  /**
   * The task or event a reference names: this session's own (`tN`), or of another session (`tN/tM`:
   * the subagent of task `tN`'s; `<session>/tM`), with that session's journal of work.
   */
  const locateItem = async (ref: string, item: "task" | "event", ctx: ExtensionContext): Promise<{ own: true; id: string } | { own: false; id: string; session: HubSession; work: JournalWork }> => {
    const parsed = parseItemRef(ref, item);
    switch (parsed.kind) {
      case "own":
        return { own: true, id: parsed.id };
      case "subagent":
      case "session": {
        const at = await locateSession(parsed.kind === "subagent" ? parsed.via : parsed.session, ctx);
        if (at.own) {
          return { own: true, id: parsed.id };
        } else {
          return { own: false, id: parsed.id, session: at.session, work: await sessions.work(at.session) };
        }
      }
      default:
        throw new Error(`unknown reference: ${JSON.stringify(parsed satisfies never)}`);
    }
  };

  /** The command whose output a reference names (`b57`, `t12`, `t3/t1`, `<session>/t12`): its session (this one's or another's) and its id there. */
  const locateOutput = async (ref: string, ctx: ExtensionContext): Promise<{ own: boolean; session: string; id: string }> => {
    const parsed = parseItemRef(ref, "output");
    switch (parsed.kind) {
      case "own":
        return { own: true, session: ctx.sessionManager.getSessionId(), id: parsed.id };
      case "subagent":
      case "session": {
        const at = await locateSession(parsed.kind === "subagent" ? parsed.via : parsed.session, ctx);
        return at.own ? { own: true, session: ctx.sessionManager.getSessionId(), id: parsed.id } : { own: false, session: at.session.id, id: parsed.id };
      }
      default:
        throw new Error(`unknown reference: ${JSON.stringify(parsed satisfies never)}`);
    }
  };

  /** A command's record in its session's store; refused, saying why, for a task that has no output or a command the store does not hold. */
  const outputRow = (reader: CommandOutputReader | undefined, at: { own: boolean; id: string }, ref: string): { reader: CommandOutputReader; row: CommandRow } => {
    const task = at.own && isTaskId(at.id) ? book.get(at.id) : undefined;
    const row = reader?.find(at.id.startsWith("b") ? { bash: Number(at.id.slice(1)) } : { task: at.id });
    if (task?.kind === "subagent") {
      throw new Error(`${ref} is a subagent's task: its output is its transcript (transcript_list { session: "${ref}" })`);
    } else if (task?.kind === "timer") {
      throw new Error(`${ref} is a timer: it has no output (task_get { id: "${ref}" } shows it)`);
    } else if (row === undefined && at.own && isTaskId(at.id) && task === undefined) {
      throw new Error(`no task ${at.id}: task_list lists the tasks of this session`);
    } else if (reader === undefined || row === undefined) {
      throw new Error(`${ref}: its output is not kept — older than ${deps.outputs.retentionDays()} days, or from before harness kept output in log/commands/, or no command of that session (a subagent's or a timer's task has none)`);
    } else {
      return { reader, row };
    }
  };

  /** A task of another session's journal, by its id there. */
  const foreignTask = (work: JournalWork, id: string, session: HubSession): Task => {
    const task = work.tasks.find((candidate) => candidate.id === id);
    if (task === undefined) {
      throw new Error(`no task ${id} in session ${session.id}: task_list { session: "${session.id}" } lists its tasks`);
    } else {
      return task;
    }
  };

  /** A list's slice: from an offset, at most `limit` rows (LIST_ROWS when none, never more than LIST_ROWS_MAX). */
  const rowsLimit = (limit: number | undefined): number => Math.max(1, Math.min(LIST_ROWS_MAX, Math.floor(limit ?? LIST_ROWS)));

  /** This session as it signs a message to another. */
  const sender = (ctx: ExtensionContext): SentFrom => ({ session: ctx.sessionManager.getSessionId(), name: deps.senderName(ctx) });

  /**
   * What a task in a terminal is sent, in one order — its new size, the text, the keys, the pointer —
   * each as a terminal sends it in the modes its program set; all checked before anything is sent: a
   * key no key has, a pointer the program did not ask for, refuse the call whole.
   */
  const ttySend = (id: string, run: TtyRun, params: TtySendParams): void => {
    const modes = run.screen.keyModes;
    const keys = (params.keys ?? []).map((name) => {
      const bytes = encodeKey(keyFromName(name), modes);
      if (bytes === undefined) {
        throw new Error(`keys: a terminal sends nothing for ${JSON.stringify(name)}`);
      } else {
        return bytes;
      }
    });
    const mouse = params.mouse !== undefined ? mouseBytes(params.mouse, run) : undefined;
    if (params.text === undefined && params.keys === undefined && params.mouse === undefined && params.resize === undefined) {
      throw new Error(`${id}: give text, keys, mouse or resize — what the terminal sends its program`);
    } else {
      if (params.resize !== undefined) {
        run.resize(params.resize.columns, params.resize.rows);
      } else {
        // its size stays
      }
      // text as typed: a line break is Enter; with one, bracketed where the program asked for pasted text so
      const typed = params.text?.replace(/\r?\n/g, "\r");
      const text = typed !== undefined && run.screen.bracketedPaste && typed.includes("\r") ? bracketedPaste(typed) : typed;
      for (const bytes of [...(text !== undefined ? [text] : []), ...keys, ...(mouse !== undefined ? [mouse] : [])]) {
        commands.send(id, bytes);
      }
    }
  };

  /**
   * A running terminal's waits output_get asks for: until its screen shows a match (or its program
   * exited: `false`), then until its program has drawn its answer; the operator's "/-" stops them, as
   * the call's own signal does. Whether the screen matched; undefined when no match was waited for.
   */
  const terminalWaits = async (toolCallId: string, run: TtyRun, params: OutputGetParams, signal: AbortSignal | undefined): Promise<boolean | undefined> => {
    const pattern = params.wait_until_screen_matches !== undefined ? regexOf(params.wait_until_screen_matches) : undefined;
    if (pattern === undefined && params.wait_until_settled !== true) {
      return undefined; // nothing to wait for: the screen as it is
    } else {
      const interrupt = interrupts.register(toolCallId);
      const aborted = signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal;
      try {
        const matched = pattern !== undefined ? (await run.until(pattern, aborted)).matched : undefined;
        if (params.wait_until_settled === true) {
          await run.settled(aborted);
        } else {
          // not asked to wait for its answer
        }
        return matched;
      } catch (error) {
        throw interrupt.signal.aborted ? interruptedError(error instanceof Error ? error : new Error(String(error)), interrupt.reason()) : error;
      } finally {
        interrupts.release(toolCallId);
      }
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
          watch_regexes: Type.Optional(Type.Array(Type.String())),
          timeout_seconds: Type.Union([Type.Number({ minimum: 1 }), Type.Null()]),
          expected_seconds: Type.Union([Type.Number({ minimum: 1 }), Type.Null()]),
          terminal: Type.Optional(Type.Object({ columns: Type.Optional(Type.Integer({ minimum: 2, maximum: 1000 })), rows: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })) })),
        }),
      ),
      session: Type.Optional(
        Type.Object({
          subagent: Type.Boolean(),
          name: Type.String(),
          prompt: Type.String(),
          cwd: Type.String(),
          mode: Type.Union([Type.Literal("plan"), Type.Literal("build")]),
          model: Type.Optional(Type.String()),
          forked_from: Type.Optional(Type.String()),
          in_foreground: Type.Optional(Type.Boolean()),
          expected_seconds: Type.Optional(Type.Number({ minimum: 1 })),
          timeout_seconds: Type.Optional(Type.Number({ minimum: 1 })),
        }),
      ),
      timer: Type.Optional(
        Type.Object({
          at_time: Type.Optional(Type.String()),
          in_seconds: Type.Optional(Type.Number({ minimum: 1 })),
          message: Type.String(),
        }),
      ),
    }),
    outputSchema: TASK_RESULT_SCHEMA as TSchema,
    executionMode: "sequential",
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      // its end is handled in the mode of this run, never in a higher one
      const resultMode = deps.mode();
      if ([params.command, params.session, params.timer].filter((kind) => kind !== undefined).length !== 1) {
        throw new Error("task_start takes exactly one of `command`, `session` and `timer`");
      } else if (params.timer !== undefined) {
        const at = timerTime(params.timer, timers.now());
        return result({ task: taskView(timers.start({ at, message: params.timer.message, resultMode })) });
      } else if (params.command !== undefined && typeof params.command.timeout_seconds === "number" && typeof params.command.expected_seconds !== "number") {
        throw new Error("command.expected_seconds: how long the work should take, in seconds — a task with a result (a timeout_seconds) has one");
      } else if (params.command !== undefined) {
        const shell = shellLaunch(ctx.cwd, deps.agentDir);
        const tty = params.command.terminal;
        // taken now: the task outlives the call, whose context is stale after a reload (the session's id stays)
        const sessionId = ctx.sessionManager.getSessionId();
        const task = commands.start({
          command: params.command.command,
          cwd: resolve(ctx.cwd, params.command.cwd ?? "."),
          shell,
          // in a terminal the command runs as it is: its output is a screen, nothing records its statuses
          output: tty !== undefined ? { kind: "tty", cols: tty.columns ?? TTY_DEFAULT.cols, rows: tty.rows ?? TTY_DEFAULT.rows } : { kind: "lines", prepared: await prepareRun(params.command.command, shell) },
          ...(params.command.name !== undefined ? { name: params.command.name } : {}),
          resultMode,
          env: commandEnv(ctx, deps.agentDir),
          toolCallId,
          mask: (text) => sessionSecrets.maskText(sessionId, text),
          watch: (params.command.watch_regexes ?? []).map(regex),
          ...(typeof params.command.timeout_seconds === "number" ? { timeoutMs: params.command.timeout_seconds * 1000 } : {}),
          ...(typeof params.command.timeout_seconds === "number" && typeof params.command.expected_seconds === "number" ? { expectMs: params.command.expected_seconds * 1000 } : {}),
        });
        return result({ task: taskView(task) });
      } else {
        const options = params.session;
        const mode: unknown = options?.mode;
        const subagent: unknown = options?.subagent;
        if (options === undefined) {
          throw new Error("task_start takes exactly one of `command`, `session` and `timer`");
        } else if (typeof subagent !== "boolean") {
          throw new Error("session.subagent: true for a subagent you follow as your task, false for a session of the workspace (no default: say which)");
        } else if (!isRunMode(mode)) {
          throw new Error("session.mode: plan or build — the mode its own work runs in");
        } else if (!subagent && options.in_foreground !== undefined) {
          throw new Error("session.in_foreground: a session of the workspace is no task — nothing waits for it");
        } else if (!subagent && (options.expected_seconds !== undefined || options.timeout_seconds !== undefined)) {
          throw new Error("session.expected_seconds, session.timeout_seconds: a session of the workspace is no task — no event comes of it");
        } else if (!subagent && options.forked_from !== undefined) {
          throw new Error("session.forked_from: a fork is a subagent's");
        } else if (!subagent) {
          const started = await startWorkspaceSession(deps.hub, {
            cwd: resolve(ctx.cwd, options.cwd),
            name: options.name,
            prompt: options.prompt,
            mode,
            ...(options.model !== undefined ? { model: options.model } : {}),
            from: sender(ctx),
            ...(deps.operatorMachine() !== undefined ? { machine: deps.operatorMachine() } : {}),
          });
          return result({ session: started });
        } else if (deps.subagent) {
          throw new Error("a subagent starts no subagents of its own");
        } else if (options.expected_seconds === undefined) {
          throw new Error("session.expected_seconds: how long its work should take, in seconds — a subagent has one");
        } else {
          const model = options.model ?? deps.model(ctx);
          const foreground = options.in_foreground === true;
          const task = await subagents.start({
            name: options.name,
            prompt: options.prompt,
            cwd: resolve(ctx.cwd, options.cwd),
            ...(options.forked_from !== undefined ? { fork: options.forked_from } : {}),
            mode,
            ...(model !== undefined ? { model } : {}),
            resultMode,
            foreground,
            expectMs: options.expected_seconds * 1000,
            ...(options.timeout_seconds !== undefined ? { timeoutMs: options.timeout_seconds * 1000 } : {}),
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
    parameters: Type.Object({ session: Type.Optional(Type.String()) }),
    outputSchema: Type.Object({ tasks: Type.Array(TASK_ROW_SCHEMA) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const at = params.session !== undefined ? await locateSession(params.session, ctx) : ({ own: true } as const);
      if (at.own) {
        return result({ tasks: book.list().map(taskRow) }, "No tasks in this session.");
      } else {
        // the newest first, as this session's own
        const tasks = (await sessions.work(at.session)).tasks;
        return result({ tasks: [...tasks].sort((a, b) => b.startedAt - a.startedAt).map(taskRow) }, `No tasks in session ${at.session.id}.`);
      }
    },
  });

  registerOwnTool(pi, {
    name: "task_get",
    label: "Task",
    parameters: Type.Object({ id: Type.String() }),
    outputSchema: Type.Object({ task: TASK_SCHEMA, events: Type.Array(EVENT_SCHEMA) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const at = await locateItem(params.id, "task", ctx);
      if (at.own) {
        return result({ task: taskView(require(at.id)), events: journal.list({ task: at.id }).map(eventView) });
      } else {
        return result({ task: taskView(foreignTask(at.work, at.id, at.session)), events: filteredEvents(at.work.events, { task: at.id }).map(eventView) });
      }
    },
  });

  registerOwnTool(pi, {
    name: "task_send",
    label: "Write to task",
    parameters: Type.Object({
      id: Type.String(),
      text: Type.Optional(Type.String()),
      keys: Type.Optional(Type.Array(Type.String())),
      mouse: Type.Optional(
        Type.Object({
          action: Type.Union([Type.Literal("click"), Type.Literal("down"), Type.Literal("up"), Type.Literal("move"), Type.Literal("scroll")]),
          cell: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 2, maxItems: 2 }),
          button: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("middle"), Type.Literal("right"), Type.Literal("up"), Type.Literal("down")])),
          modifier_keys: Type.Optional(Type.Array(Type.Union([Type.Literal("shift"), Type.Literal("alt"), Type.Literal("ctrl")]))),
        }),
      ),
      resize: Type.Optional(Type.Object({ columns: Type.Integer({ minimum: 2, maximum: 1000 }), rows: Type.Integer({ minimum: 1, maximum: 1000 }) })),
    }),
    outputSchema: Type.Object({
      task: optional(TASK_SCHEMA),
      session: optional(SESSION_REF_SCHEMA),
      delivered: Type.Optional(Type.Union([Type.Literal("into-its-run"), Type.Literal("as-a-new-run")])),
    }) as TSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const terminal = params.keys !== undefined || params.mouse !== undefined || params.resize !== undefined;
      if (isTaskId(params.id)) {
        const task = require(params.id);
        const run = commands.tty(task.id);
        switch (task.kind) {
          case "command":
            if (run !== undefined) {
              ttySend(task.id, run, params);
            } else if (terminal) {
              throw new Error(`${task.id} runs without a terminal: keys, mouse and resize are a terminal task's (task_start command.terminal) — text goes to its stdin`);
            } else {
              commands.send(task.id, needText(params.text));
            }
            break;
          case "subagent":
            if (terminal) {
              throw new Error(`${task.id} is a subagent: it takes a message (text), not keys`);
            } else {
              await subagents.send(task.id, needText(params.text), "agent");
            }
            break;
          case "timer":
            throw new Error(`${task.id} is a timer: it takes no input — task_stop cancels it`);
          default:
            throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
        }
        return result({ task: taskView(require(params.id)) });
      } else {
        // a session of the hub: a message as from the operator, marked with this session
        const at = await locateSession(params.id, ctx);
        const text = terminal ? undefined : needText(params.text);
        if (text === undefined) {
          throw new Error(`${params.id} is a session: it takes a message (text), not keys`);
        } else if (at.own) {
          throw new Error(`${params.id} is this session: a message to it is your own answer`);
        } else {
          const session = at.session;
          const agent = session.agent?.id ?? (session.path !== undefined ? (await deps.hub.request("agent_start", { sessionFile: session.path })).agent.id : undefined);
          if (agent === undefined) {
            throw new Error(`session ${session.id} has neither an agent nor a journal`);
          } else {
            const machine = deps.operatorMachine();
            const answer = await deps.hub.call<{ delivered?: unknown }>(agent, { type: "harness_prompt", text, from: sender(ctx), ...(machine !== undefined ? { machine } : {}) });
            return result({
              session: { id: session.id, ...(session.name !== undefined ? { name: session.name } : {}) },
              ...(answer.delivered === "steer" ? { delivered: "into-its-run" } : answer.delivered === "start" ? { delivered: "as-a-new-run" } : {}),
            });
          }
        }
      }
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
        case "timer":
          return result({ task: taskView(timers.stop(task.id, "model")) });
        default:
          throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
      }
    },
  });

  registerOwnTool(pi, {
    name: "task_handle_result_in_plan",
    label: "Handle result in PLAN",
    parameters: Type.Object({ id: Type.String() }),
    outputSchema: Type.Object({ task: TASK_SCHEMA, note: Type.Optional(Type.String()) }) as TSchema,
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
          case "timer":
            return result({ task: taskView(timers.handleResultIn(task.id, "plan")) });
          default:
            throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
        }
      }
    },
  });

  registerOwnTool(pi, {
    name: "output_get",
    label: "Output",
    parameters: Type.Object({
      id: Type.Optional(Type.String()),
      lines: Type.Optional(Type.String()),
      grep: Type.Optional(Type.String()),
      context_line_count: Type.Optional(Type.Integer({ minimum: 0, maximum: CONTEXT_LINES_MAX })),
      channel: Type.Optional(Type.Union(OUTPUT_CHANNELS.map((channel) => Type.Literal(channel)))),
      file: Type.Optional(Type.Boolean()),
      with_styles: Type.Optional(Type.Boolean()),
      as_image: Type.Optional(Type.Boolean()),
      wait_until_screen_matches: Type.Optional(Type.String()),
      wait_until_settled: Type.Optional(Type.Boolean()),
    }),
    outputSchema: Type.Union([
      OUTPUT_VIEW_SCHEMA,
      Type.Object({
        match_count: Type.Integer({ minimum: 0 }),
        command_count: Type.Integer({ minimum: 0 }),
        selected_line_count: Type.Integer({ minimum: 0 }),
        returned_line_count: Type.Optional(Type.Integer({ minimum: 0 })),
        matches: Type.Optional(Type.Array(Type.Object({ id: Type.String(), first_line: Type.Integer({ minimum: 0 }), last_line: Type.Integer({ minimum: 0 }), text: Type.String() }))),
        file: Type.Optional(Type.Object({ path: Type.String(), size_bytes: Type.Integer({ minimum: 0 }), line_count: Type.Integer({ minimum: 0 }) })),
      }),
    ]) as TSchema,
    executionMode: "parallel",
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const workspace = await scratchWorkspaceRoot(ctx);
      const screenAsked = params.with_styles !== undefined || params.as_image !== undefined || params.wait_until_screen_matches !== undefined || params.wait_until_settled !== undefined;
      if (params.id === undefined && params.grep === undefined) {
        throw new Error("output_get: give the command's id, or grep without it to search the output of every command of the session");
      } else if (params.id === undefined && (screenAsked || params.lines !== undefined)) {
        throw new Error("output_get: lines and a terminal's arguments read one command: give its id");
      } else if (params.id === undefined) {
        return result(searchSession(deps.outputs.own(), params, "", workspace));
      } else {
        const id = params.id;
        const at = await locateOutput(id, ctx);
        const opened = deps.outputs.open(at.session);
        try {
          const { reader, row } = outputRow(opened.reader, at, id);
          const task = at.own && isTaskId(at.id) ? book.get(at.id) : undefined;
          const header = task !== undefined && task.kind === "command" ? { id, ...endFields(task), ...countsView(row.lines) } : rowFields(row, id);
          if (!row.terminal && screenAsked) {
            throw new Error(`${id} runs without a terminal: with_styles, as_image, wait_until_screen_matches and wait_until_settled are a terminal task's (task_start command.terminal)`);
          } else if (row.terminal && params.channel !== undefined) {
            throw new Error(`${id} runs in a terminal: it has no channels, only its screen and its lines`);
          } else if (!row.terminal) {
            const chosen = selection(storedLines(reader, row, channelsOf(params.channel)), params, params.channel ?? "all");
            return result({ ...header, ...selected(chosen, params.file === true ? { workspace, ref: id } : undefined) });
          } else {
            const run = at.own ? commands.tty(at.id) : undefined;
            const replayed = run === undefined ? await replayTerminal(reader.terminalEvents(row.key)) : undefined;
            try {
              const screen = run?.screen ?? replayed?.screen;
              if (screen === undefined) {
                throw new Error(`${id}: its screen is neither running here nor kept`);
              } else if (params.lines !== undefined || params.grep !== undefined) {
                const chosen = selection(terminalLines(screen), params, "lines");
                return result({ ...header, ...selected(chosen, params.file === true ? { workspace, ref: id } : undefined) });
              } else {
                const matched = run !== undefined ? await terminalWaits(toolCallId, run, params, signal) : undefined;
                const ended = run === undefined || run.exit !== undefined;
                const view = screenView(screen, { styles: params.with_styles === true, trim: ended });
                const image = params.as_image === true ? writtenFile(workspace, numbered(workspace, `${safeName(id)}-screen`, ".png"), await screenPicture(screen), 0) : undefined;
                const kept =
                  params.file === true
                    ? writtenFile(workspace, numbered(workspace, `${safeName(id)}-screen${params.with_styles === true ? "-styles" : ""}`, ".txt"), `${screenPlain(screen, params.with_styles === true)}\n`, screenPlain(screen, params.with_styles === true).split("\n").length)
                    : undefined;
                return result({
                  ...header,
                  screen: view.screen,
                  ...(kept !== undefined ? { file: kept } : { text: view.text, ...(view.styles !== undefined ? { styles: view.styles } : {}) }),
                  ...(image !== undefined ? { image: { path: image.path, size_bytes: image.size_bytes } } : {}),
                  ...(matched !== undefined ? { screen_matched: matched } : {}),
                });
              }
            } finally {
              replayed?.dispose();
            }
          }
        } finally {
          opened.close();
        }
      }
    },
  }, { SETTLED_MS });

  registerOwnTool(pi, {
    name: "event_list",
    label: "Events",
    parameters: Type.Object({
      session: Type.Optional(Type.String()),
      since: Type.Optional(Type.String()),
      source: Type.Optional(Type.String()),
      task: Type.Optional(Type.String()),
    }),
    outputSchema: Type.Object({ events: Type.Array(EVENT_ROW_SCHEMA) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const filter = { ...(params.since !== undefined ? { since: params.since } : {}), ...(params.source !== undefined ? { source: params.source } : {}), ...(params.task !== undefined ? { task: params.task } : {}) };
      const at = params.session !== undefined ? await locateSession(params.session, ctx) : ({ own: true } as const);
      if (at.own) {
        return result({ events: journal.list(filter).map(eventRow) }, "No events in this session's journal match.");
      } else {
        return result({ events: filteredEvents((await sessions.work(at.session)).events, filter).map(eventRow) }, `No events in session ${at.session.id}'s journal match.`);
      }
    },
  });

  registerOwnTool(pi, {
    name: "event_get",
    label: "Event",
    parameters: Type.Object({ id: Type.String() }),
    outputSchema: Type.Object({ event: EVENT_SCHEMA }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const at = await locateItem(params.id, "event", ctx);
      const event = at.own ? journal.get(at.id) : at.work.events.find((candidate) => candidate.id === at.id);
      if (event === undefined) {
        throw new Error(`no event ${params.id}: event_list lists the events of ${at.own ? "this session" : `session ${at.session.id}`}`);
      } else {
        return result({ event: eventView(event) });
      }
    },
  });

  registerOwnTool(pi, {
    name: "session_list",
    label: "Sessions",
    parameters: Type.Object({
      cwd: Type.Optional(Type.String()),
      grep: Type.Optional(Type.String()),
      first_row: Type.Optional(Type.Integer({ minimum: 1 })),
      row_limit: Type.Optional(Type.Integer({ minimum: 1 })),
    }),
    outputSchema: Type.Object({ sessions: Type.Array(SESSION_ROW_SCHEMA), next_first_row: Type.Optional(Type.Integer({ minimum: 1 })) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const pattern = params.grep !== undefined ? regex(params.grep) : undefined;
      const cwd = params.cwd !== undefined ? resolve(ctx.cwd, params.cwd) : undefined;
      const all = (await sessions.list()).filter(
        (session) => (cwd === undefined || resolve(session.cwd) === cwd) && (pattern === undefined || [session.name, session.firstMessage, session.cwd].some((text) => text !== undefined && pattern.test(text))),
      );
      // the rows skipped: the first row is 1
      const from = Math.max(0, Math.floor(params.first_row ?? 1) - 1);
      const shown = all.slice(from, from + rowsLimit(params.row_limit));
      const rows = shown.map((session) => ({
        id: session.id,
        ...(session.name !== undefined ? { name: session.name } : {}),
        cwd: session.cwd,
        modified_time: new Date(session.modified).toISOString(),
        agent_working: running(session),
        ...(session.parent !== undefined ? { parent_session: session.parent } : {}),
      }));
      return result({ sessions: rows, ...(from + shown.length < all.length ? { next_first_row: from + shown.length + 1 } : {}) }, "No sessions match.");
    },
  });

  registerOwnTool(pi, {
    name: "transcript_list",
    label: "Transcript",
    parameters: Type.Object({
      session: Type.String(),
      first_entry_number: Type.Optional(Type.Integer()),
      row_limit: Type.Optional(Type.Integer({ minimum: 1 })),
      grep: Type.Optional(Type.String()),
      kinds: Type.Optional(Type.Array(Type.String())),
    }),
    outputSchema: Type.Object({ session: Type.String(), entry_count: Type.Integer({ minimum: 0 }), rows: Type.Array(TRANSCRIPT_ROW_SCHEMA), next_first_entry_number: Type.Optional(Type.Integer({ minimum: 1 })) }) as TSchema,
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      const unknownKinds = (params.kinds ?? []).filter((kind) => !(ROW_KINDS as readonly string[]).includes(kind));
      if (unknownKinds.length > 0) {
        throw new Error(`kinds: ${unknownKinds.join(", ")} — the kinds are ${ROW_KINDS.join(", ")}`);
      } else {
        const session = await sessions.find(params.session, subagentSession);
        const kinds = new Set<string>(params.kinds ?? DEFAULT_KINDS);
        const pattern = params.grep !== undefined ? regex(params.grep) : undefined;
        const limit = rowsLimit(params.row_limit);
        const end = session.count + 1;
        // an entry number; negative counts from the end; none: the last `limit` entries
        const first = params.first_entry_number;
        const start = first === undefined ? Math.max(1, end - limit) : first < 0 ? Math.max(1, end + Math.floor(first)) : Math.max(1, Math.floor(first));
        const rows: TranscriptRow[] = [];
        let next: number | undefined;
        let at = start;
        while (next === undefined && at < end) {
          const { entries } = await sessions.entries(session, at, Math.min(end, at + TRANSCRIPT_WINDOW));
          for (const line of entries) {
            const kept = entryRows(line).filter((row) => kinds.has(row.kind as RowKind) && (pattern === undefined || pattern.test(row.text)));
            if (next !== undefined) {
              // the answer is full: its rows end before this entry
            } else if (rows.length > 0 && rows.length + kept.length > limit) {
              next = line.n;
            } else {
              rows.push(...kept);
            }
          }
          at = entries.length > 0 ? (entries.at(-1)?.n ?? at) + 1 : end;
        }
        const shown = rows.map((row) => ({ entry_number: row.n, time: row.at, kind: row.kind, text: row.text }));
        return result({ session: session.id, entry_count: session.count, rows: shown, ...(next !== undefined ? { next_first_entry_number: next } : {}) });
      }
    },
  });

  registerOwnTool(pi, {
    name: "transcript_get",
    label: "Transcript entry",
    parameters: Type.Object({ session: Type.String(), entry_number: Type.Integer({ minimum: 1 }) }),
    executionMode: "parallel",
    async execute(_toolCallId, params) {
      const session = await sessions.find(params.session, subagentSession);
      const n = Math.floor(params.entry_number);
      const line = (await sessions.entries(session, n, n + 1)).entries.find((entry) => entry.n === n);
      if (line === undefined) {
        throw new Error(`session ${session.id} has no entry ${n} (its entries: 1 to ${session.count})`);
      } else {
        const whole = entryWhole(line);
        return result({ session: session.id, entry_number: whole.n, entry: whole.entry });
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
