// pi's write, edit and bash, re-registered as sequential (a batch holding one of them runs in
// order, so a dependent call sees the previous call's effect). bash keeps pi's name, parameters
// and rows but runs as command tasks run (run.ts: the session's shell with pipefail, its own
// process group, the session's environment and secrets, recorded: record.ts) and keeps its output
// whole in a directory of its own; its answer is command-result.ts's block — the verdict, the last
// lines of what the command showed, the log. It gets a per-call interrupt
// for "/-". bash is for quick commands: its timeout is required and at most BASH_MAX_S (a longer one
// is refused before it runs: such a command is a task). The operator's /background moves a running
// call to a command task, as it runs: the answer names the task, whose end is an event.

import {
  createBashToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  type AgentToolUpdateCallback,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DETAIL_TYPES, entryValue, writeEntry } from "#protocol/documents/entries.ts";
import { OUTPUT_STAMP, terminalText } from "#protocol/terminal-text.ts";
import { scratchWorkspaceRoot } from "../core/authorize.ts";
import { registerOwnTool } from "../core/tool-texts.ts";
import { interruptedError, type Interrupts } from "../core/interrupts.ts";
import { ANSWER_CHARS, ANSWER_LINES, commandBlockText, commandSeconds, STRUCTURED_STREAM_MAX_BYTES } from "./command-result.ts";
import type { Verdict } from "./record.ts";
import { commandLogDir } from "#store/session-workspace.ts";
import { commandEnv, CommandOutput, prepareRun, runToEnd, type RunEnd } from "./run.ts";
import { sessionSecrets } from "./secrets.ts";
import { shellLaunch } from "./shell.ts";
import type { Commands } from "../tasks/command.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskForModel } from "#protocol/tasks.ts";

/** The longest a bash call may run, as the model is told (seconds): bash is for quick commands, anything longer is a task. */
export const BASH_MAX_S = 30;
/**
 * The longest one is let run: BASH_MAX_S, or HARNESS_BASH_MAX_S for a test's stand, whose scripted
 * commands wait for its steps (a gate, an interrupt) and are never stopped by a slow machine's chance.
 */
const BASH_LIMIT_S = Number(process.env.HARNESS_BASH_MAX_S ?? BASH_MAX_S);

/** The values bash's texts name (the instruction sets' `tools.bash`). */
const BASH_TEXT_VALUES = {
  BASH_MAX_S,
  ANSWER_LINES,
  ANSWER_CHARS,
  STREAM_MAX_MB: STRUCTURED_STREAM_MAX_BYTES / 1024 / 1024,
};

const SIZE = Type.Object({ bytes: Type.Number(), lines: Type.Number() });
const LOGS = Type.Object({ dir: Type.String(), stdout: Type.String(), stderr: Type.String(), combined: Type.String(), view: Type.String() });

/**
 * What a codemode script gets of a bash call: its end, or the task it was handed over as. A failed
 * verdict is an error for the model; scripts still get this value. `stdout` and `stderr` are what the
 * command showed, exactly as it printed them; `failed`, the command that failed.
 */
const BASH_OUTPUT_SCHEMA = Type.Union([
  Type.Object({
    exit_code: Type.Number(),
    failed: Type.Optional(Type.Object({ command: Type.String(), status: Type.Number() })),
    wall_time_seconds: Type.Number(),
    logs: LOGS,
    sizes: Type.Object({ stdout: SIZE, stderr: SIZE, combined: SIZE }),
    stdout: Type.Optional(Type.String()),
    stderr: Type.Optional(Type.String()),
  }),
  Type.Object({
    task: Type.Object({ id: Type.String() }, { additionalProperties: true }),
    logs: LOGS,
  }),
]);

const BASH_PARAMETERS = Type.Object({
  command: Type.String(),
  timeout: Type.Number(),
});

/** The bash calls running in this agent: the operator's /background hands them over. */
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

/** The latest lines the operator's row keeps of a call handed over. */
const SHOWN_LINES = 20;

/**
 * What the operator's row shows of an ended call (the model's answer is the content): the lines the
 * model is shown, and where the whole log is (pi's row draws `fullOutputPath`). Every client reads
 * it (protocol `DETAIL_TYPES.bash`).
 */
type BashShown = { shown: string; fullOutputPath?: string };

/** The status line of a bash call: `done (exit 0) · 2.4 s`, `failed (exit 1) · 0.3 s`, `timed out after 30 s · 30.0 s`. */
export function bashStatus(end: RunEnd, verdict: Verdict, timeout: number | undefined): string {
  const how =
    end.how === "aborted"
      ? "aborted"
      : end.how === "timeout"
        ? `timed out after ${timeout ?? 0} s`
        : end.signal !== undefined
          ? `killed by ${end.signal}`
          : `${verdict.failed !== undefined ? "failed" : "done"} (exit ${verdict.exitCode ?? "unknown"})`;
  return `${how} · ${commandSeconds(end.ms)}`;
}

/**
 * The latest output to the operator's row while the command runs, at most every LIVE_THROTTLE_MS,
 * as a terminal's lines would show it (terminal-text.ts): its escapes never reach the row.
 */
function liveView(onUpdate: AgentToolUpdateCallback | undefined): { add(text: string): void; latest(lines: number): string; stop(): void } {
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
  registerOwnTool(pi, {
    ...bashTool,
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
      // handed over by the operator's /background
      let handOver = (): void => undefined;
      const handover = new Promise<void>((resolve) => (handOver = resolve));
      let told = (_task: string | undefined): void => undefined;
      const task = new Promise<string | undefined>((resolve) => (told = resolve));
      const forget = calls.add(toolCallId, { handOver: () => handOver(), task });
      // the row runs from the start, before any output: its time counts (as pi's bash does)
      onUpdate?.({ content: [], details: undefined });
      try {
        if (typeof params.timeout !== "number" || !Number.isFinite(params.timeout) || params.timeout <= 0) {
          throw new Error(`Not run: timeout is required, a number of seconds, at most ${BASH_MAX_S}.`);
        } else if (params.timeout > BASH_LIMIT_S) {
          throw new Error(
            `Not run: bash is for commands that finish within ${BASH_MAX_S} seconds, and this timeout is ${params.timeout}. Start this command with task_start (a name, timeout_s): it runs as a task, the operator sees it, and its end starts a new run.`,
          );
        } else {
          const shell = shellLaunch(ctx.cwd, agentDir);
          // taken now: the output may outlive the call (the operator's /background), the call's context with it stale after a reload
          const sessionId = ctx.sessionManager.getSessionId();
          const output = new CommandOutput(commandLogDir(await scratchWorkspaceRoot(ctx), "bash", toolCallId), await prepareRun(params.command, shell), {
            mask: (text) => sessionSecrets.maskText(sessionId, text),
          });
          const end = await runToEnd({
            command: params.command,
            cwd: ctx.cwd,
            shell,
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
              resultMode: deps.mode(),
            });
            told(adopted.id);
            const seconds = commandSeconds(end.ms);
            const text = [
              `The operator moved this command to task ${adopted.id} after ${seconds}. It keeps running, now without a timeout. Its end will come as an event: if your next step needs its result, end the run. task_output reads its output, task_stop stops it.`,
              `log: ${output.logs.combined}`,
            ].join("\n");
            const details = writeEntry(DETAIL_TYPES.bash, { shown: [live.latest(SHOWN_LINES), `→ ${adopted.id} · ${seconds}`].filter((part) => part !== "").join("\n\n") });
            // a typed object, as the task tools' (tasks/tools.ts): JSON by construction
            const structuredContent = { task: taskForModel(adopted, Date.now()), logs: output.logs } as never;
            return { content: [{ type: "text" as const, text }], details, structuredContent };
          } else {
            told(undefined);
          }
          const sizes = output.sizes();
          const verdict = output.verdict(end.exitCode);
          const status = bashStatus(end, verdict, params.timeout);
          const stopped = end.how === "timeout" ? `\nStopped at its timeout (${params.timeout} s). If it needs longer, start it with task_start.` : "";
          const block = output.block(`${status}${stopped}`, end.how === "exit" && end.signal === undefined ? verdict.failed : undefined);
          const text = commandBlockText(block);
          const failed = end.how !== "exit" || end.signal !== undefined || verdict.failed !== undefined;
          // the operator's row: the lines as printed (their stamps are the model's), and where the whole
          // log is only when the row does not hold all of it
          const printed = block.lines.map((line) => line.replace(OUTPUT_STAMP, ""));
          const shown: BashShown = {
            shown: [printed.join("\n"), ...(failed ? [status] : [])].filter((part) => part !== "").join("\n\n"),
            ...(block.log.lines > printed.length || block.view !== undefined ? { fullOutputPath: output.logs.combined } : {}),
          };
          const details = writeEntry(DETAIL_TYPES.bash, shown);
          switch (end.how) {
            case "aborted":
            case "timeout":
              throw interruptedError(new Error(text), interrupt.reason());
            case "exit": {
              const stdout = output.shownStream("stdout");
              const stderr = output.shownStream("stderr");
              const structuredContent = {
                exit_code: verdict.exitCode ?? 1,
                ...(verdict.failed !== undefined ? { failed: verdict.failed } : {}),
                wall_time_seconds: Math.round(end.ms / 100) / 10,
                logs: output.logs,
                sizes,
                ...(stdout !== undefined ? { stdout } : {}),
                ...(stderr !== undefined ? { stderr } : {}),
              };
              const content = [{ type: "text" as const, text }];
              return failed ? { content, details, structuredContent, isError: true } : { content, details, structuredContent };
            }
            default:
              throw new Error(`unknown end of a command: ${String(end satisfies never)}`);
          }
        }
      } finally {
        told(undefined); // ended, or failed before it ran
        forget();
        live.stop();
        interrupts.release(toolCallId);
      }
    },
  }, BASH_TEXT_VALUES);
}
