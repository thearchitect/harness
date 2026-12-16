// pi's write, edit and bash, re-registered as sequential (a batch holding one of them runs in
// order, so a dependent call sees the previous call's effect). bash keeps pi's name, parameters
// and rows but runs as command tasks run (run.ts: the session's shell with pipefail, its own
// process group, the session's environment and secrets) and keeps its output whole in a directory
// of its own (stdout.log, stderr.log, combined.log); its answer is command-result.ts's — the whole
// output when it is small, else only the logs. It gets a per-call interrupt for "/-". Its timeout
// is required; a call still running after HANDOVER_MS (or when the operator says /background) is
// handed over as a command task, as it runs: the answer names the task, whose end is an event.

import {
  createBashToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  type AgentToolUpdateCallback,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { Type } from "typebox";
import { DETAIL_TYPES, entryValue, writeEntry } from "#protocol/documents/entries.ts";
import { terminalText } from "#protocol/terminal-text.ts";
import { scratchWorkspaceRoot } from "../core/authorize.ts";
import { interruptedError, type Interrupts } from "../core/interrupts.ts";
import { commandResultText, commandSeconds, STRUCTURED_STREAM_MAX_BYTES } from "./command-result.ts";
import { commandEnv, commandLogDir, CommandOutput, runToEnd, type RunEnd } from "./run.ts";
import { shellLaunch } from "./shell.ts";
import type { Commands } from "../tasks/command.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskForModel } from "#protocol/tasks.ts";

/**
 * How long a bash call runs before it is handed over as a task (seconds; HARNESS_BASH_HANDOVER_S
 * sets another: a test's stand, which hands over without waiting this long).
 */
export const HANDOVER_S = Number(process.env.HARNESS_BASH_HANDOVER_S ?? "30");
/** The handover the model is told of: the product's, whatever a test's stand sets. */
const TOLD_HANDOVER_S = 30;

export const BASH_DESCRIPTION = `Run a command in the session's shell and wait for its end. Its output goes into a directory of its own: \`stdout.log\`, \`stderr.log\`, \`combined.log\`. The answer gives the exit status, each stream's size and the directory, plus the output itself when the combined output is at most 100 lines and 12 KB. Write the command as it is and read larger output from the logs. Commands that cut or divert their output are refused (see the guidelines). A timeout in seconds is required: the longest the command may take. A command still running after ${TOLD_HANDOVER_S} s is handed over as a task, as it runs: the answer names the task (task_output reads its output, task_stop stops it), and its end comes as an event.`;

const SIZE = Type.Object({ bytes: Type.Number(), lines: Type.Number() });
const LOGS = Type.Object({ dir: Type.String(), stdout: Type.String(), stderr: Type.String(), combined: Type.String() });

/** What a codemode script gets of a bash call: its end, or the task it was handed over as. A non-zero exit is an error for the model; scripts still get this value. */
const BASH_OUTPUT_SCHEMA = Type.Union([
  Type.Object({
    exit_code: Type.Number(),
    wall_time_seconds: Type.Number(),
    logs: LOGS,
    sizes: Type.Object({ stdout: SIZE, stderr: SIZE, combined: SIZE }),
    stdout: Type.Optional(Type.String({ description: `The whole stdout, when at most ${STRUCTURED_STREAM_MAX_BYTES / 1024 / 1024} MB (else only its log)` })),
    stderr: Type.Optional(Type.String({ description: `The whole stderr, when at most ${STRUCTURED_STREAM_MAX_BYTES / 1024 / 1024} MB (else only its log)` })),
  }),
  Type.Object({
    task: Type.Object({ id: Type.String() }, { additionalProperties: true, description: `Still running after ${TOLD_HANDOVER_S} s (or moved by the operator): the task it runs on as; its end comes as an event` }),
    logs: LOGS,
  }),
]);

const BASH_PARAMETERS = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
  timeout: Type.Number({ description: "Timeout in seconds: the longest the command may take (required)" }),
});

/** The bash calls running in this agent: the operator's /background hands them over at once. */
export class BashCalls {
  private readonly running = new Map<string, { handOver(): void; task: Promise<string | undefined> }>();

  /** A call, until the returned call; `task` resolves with its task once handed over, undefined once it ended. */
  add(id: string, call: { handOver(): void; task: Promise<string | undefined> }): () => void {
    this.running.set(id, call);
    return () => {
      this.running.delete(id);
    };
  }

  /** Hands every running call over; resolves with the tasks they run on (a call ending meanwhile has none). */
  async handOverAll(): Promise<string[]> {
    const calls = [...this.running.values()];
    for (const call of calls) {
      call.handOver();
    }
    const tasks = await Promise.all(calls.map((call) => call.task));
    return tasks.filter((task): task is string => task !== undefined);
  }
}

export type BuiltinsDeps = {
  interrupts: Interrupts;
  /** pi's agent directory (its settings name the shell and its prefix). */
  agentDir: string;
  /** The session's command tasks: a call handed over runs on there. */
  commands: Commands;
  /** The mode of the run going on: a handed-over call's end is handled in it. */
  mode: () => RunMode;
  calls: BashCalls;
};

/** The live view of a running call (the operator's row): its latest output, at most this much. */
const LIVE_BYTES = 64 * 1024;
const LIVE_THROTTLE_MS = 100;

/** The latest lines the operator's row keeps of an output too large for the answer. */
const SHOWN_LINES = 20;

/**
 * What the operator's row shows of an ended call (the model's answer is the content): its output
 * when it fits, else its latest lines and where the whole waits (pi's row draws `fullOutputPath`).
 * Every client reads it (protocol `DETAIL_TYPES.bash`).
 */
type BashShown = { shown: string; fullOutputPath?: string };

/** The status line of a bash call: `exit 0 · 2.4 s`, `timed out after 30 s · 30.0 s`. */
function bashStatus(end: RunEnd, timeout: number | undefined): string {
  const how =
    end.how === "aborted"
      ? "aborted"
      : end.how === "timeout"
        ? `timed out after ${timeout ?? 0} s`
        : end.signal !== undefined
          ? `killed by ${end.signal}`
          : `exit ${end.exitCode ?? "unknown"}`;
  return `${how} · ${commandSeconds(end.ms)}`;
}

/** A stream's whole text for scripts, when it is small enough to be a value. */
function streamValue(path: string, bytes: number): string | undefined {
  if (bytes > STRUCTURED_STREAM_MAX_BYTES) {
    return undefined;
  } else {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined; // its log could not be written: its path says where it would be
    }
  }
}

/**
 * The latest output to the operator's row while the command runs, at most every LIVE_THROTTLE_MS,
 * as a terminal's lines would show it (terminal-text.ts): its escapes never reach the row.
 */
function liveView(onUpdate: AgentToolUpdateCallback | undefined): { add(text: string): void; latest(lines: number): string; raw(): string; stop(): void } {
  let live = "";
  let timer: NodeJS.Timeout | undefined;
  const flush = (): void => {
    timer = undefined;
    onUpdate?.({ content: [{ type: "text", text: terminalText(live) }], details: undefined });
  };
  return {
    add(text) {
      live = (live + text).slice(-LIVE_BYTES);
      if (onUpdate !== undefined && timer === undefined) {
        timer = setTimeout(flush, LIVE_THROTTLE_MS);
      } else {
        // no view, or an update is due already
      }
    },
    latest(lines) {
      const whole = live.length < LIVE_BYTES ? live : live.slice(live.indexOf("\n") + 1); // its first line may be cut
      return terminalText(whole).replace(/\n$/, "").split("\n").slice(-lines).join("\n");
    },
    raw() {
      return live;
    },
    stop() {
      clearTimeout(timer);
    },
  };
}

export function registerBuiltins(pi: ExtensionAPI, deps: BuiltinsDeps): void {
  const { interrupts, agentDir, commands, calls } = deps;
  pi.registerTool({ ...createWriteToolDefinition(process.cwd()), executionMode: "sequential" });
  pi.registerTool({ ...createEditToolDefinition(process.cwd()), executionMode: "sequential" });

  const bashTool = createBashToolDefinition(process.cwd());
  pi.registerTool({
    ...bashTool,
    description: BASH_DESCRIPTION,
    parameters: BASH_PARAMETERS,
    prepareArguments: undefined, // pi's bash has none: its type is of pi's optional timeout
    outputSchema: BASH_OUTPUT_SCHEMA,
    executionMode: "sequential",
    renderResult: (result, options, theme, context) => {
      const shown = entryValue(DETAIL_TYPES.bash, result.details)?.shown; // pi's own results (format 0): their content is the row
      const drawn = shown !== undefined ? { ...result, content: [{ type: "text" as const, text: shown }] } : result;
      if (bashTool.renderResult === undefined) {
        throw new Error("pi's bash has no row of its result");
      } else {
        return bashTool.renderResult(drawn as Parameters<typeof bashTool.renderResult>[0], options, theme, context);
      }
    },
    execute: async (toolCallId, params, signal, onUpdate, ctx) => {
      const interrupt = interrupts.register(toolCallId);
      const live = liveView(onUpdate);
      // handed over after HANDOVER_S, or at once by the operator's /background
      let handOver = (): void => undefined;
      const handover = new Promise<void>((resolve) => (handOver = resolve));
      let told = (_task: string | undefined): void => undefined;
      const task = new Promise<string | undefined>((resolve) => (told = resolve));
      const forget = calls.add(toolCallId, { handOver: () => handOver(), task });
      const handoverTimer = setTimeout(() => handOver(), HANDOVER_S * 1000);
      // the row runs from the start, before any output: its time counts (as pi's bash does)
      onUpdate?.({ content: [], details: undefined });
      try {
        if (typeof params.timeout !== "number" || !Number.isFinite(params.timeout) || params.timeout <= 0) {
          throw new Error("timeout is required: a finite number of seconds, the longest the command may take");
        } else {
          const output = new CommandOutput(commandLogDir(await scratchWorkspaceRoot(ctx), "bash", toolCallId));
          const end = await runToEnd({
            command: params.command,
            cwd: ctx.cwd,
            shell: shellLaunch(ctx.cwd, agentDir),
            env: commandEnv(ctx, agentDir),
            output,
            signal: signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal,
            timeoutMs: params.timeout * 1000,
            onData: (text) => live.add(text),
            handover,
          });
          live.stop();
          if (end.how === "handed") {
            // runs on as a task: its output so far is in these logs, the rest goes there too
            const adopted = commands.adopt({
              command: params.command,
              cwd: ctx.cwd,
              child: end.child,
              output: end.output,
              startedAt: end.startedAt,
              timeoutMs: end.leftMs,
              resultMode: deps.mode(),
              tail: live.raw(),
            });
            told(adopted.id);
            const seconds = commandSeconds(end.ms);
            const text = `still running after ${seconds}: handed over as task ${adopted.id}, running on (task_output reads its output, task_stop stops it); its end comes as an event\nlogs: ${output.logs.dir}/{stdout,stderr,combined}.log`;
            const details = writeEntry(DETAIL_TYPES.bash, { shown: [live.latest(SHOWN_LINES), `→ ${adopted.id} · ${seconds}`].filter((part) => part !== "").join("\n\n") });
            // a typed object, as the task tools' (tasks/tools.ts): JSON by construction
            const structuredContent = { task: taskForModel(adopted, Date.now()), logs: output.logs } as never;
            return { content: [{ type: "text" as const, text }], details, structuredContent };
          } else {
            told(undefined);
          }
          const sizes = output.sizes();
          const status = bashStatus(end, params.timeout);
          const fitting = output.fitting();
          const text = commandResultText(status, sizes, output.logs, fitting);
          const failed = end.how !== "exit" || end.exitCode !== 0;
          const shown: BashShown =
            fitting !== undefined
              ? { shown: failed ? [fitting.replace(/\n$/, ""), status].filter((part) => part !== "").join("\n\n") : fitting }
              : { shown: [live.latest(SHOWN_LINES), ...(failed ? [status] : [])].join("\n\n"), fullOutputPath: output.logs.combined };
          const details = writeEntry(DETAIL_TYPES.bash, shown);
          switch (end.how) {
            case "aborted":
            case "timeout":
              throw interruptedError(new Error(text), interrupt.reason());
            case "exit": {
              const stdout = streamValue(output.logs.stdout, sizes.stdout.bytes);
              const stderr = streamValue(output.logs.stderr, sizes.stderr.bytes);
              const structuredContent = {
                exit_code: end.exitCode ?? 1,
                wall_time_seconds: Math.round(end.ms / 100) / 10,
                logs: output.logs,
                sizes,
                ...(stdout !== undefined ? { stdout } : {}),
                ...(stderr !== undefined ? { stderr } : {}),
              };
              const content = [{ type: "text" as const, text }];
              return end.exitCode === 0 ? { content, details, structuredContent } : { content, details, structuredContent, isError: true };
            }
            default:
              throw new Error(`unknown end of a command: ${String(end satisfies never)}`);
          }
        }
      } finally {
        clearTimeout(handoverTimer);
        told(undefined); // ended, or failed before it ran
        forget();
        live.stop();
        interrupts.release(toolCallId);
      }
    },
  });
}
