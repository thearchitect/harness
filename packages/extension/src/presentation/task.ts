// The task tools' rows. `task_start`'s call shows what starts — a command with its timeout (or that
// it runs until stopped), or a subagent's `@name` with its mode, model and task. Every task tool's
// result is its YAML, raw and whole, highlighted as YAML and never folded: it is what the model
// read. A subagent's task in the foreground has its transcript drawn below the call, ending with
// its last message: collapsed, its row shows only the call (an error always), expanded the result.

import { highlightCode, type Theme, type ToolRenderers, type ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import { Container, Text, type Component } from "@earendil-works/pi-tui";
import { timeoutLabel } from "#protocol/task-labels.ts";

/** `foreground`, `timeout_s`: the names of an earlier harness's calls, kept in stored sessions. */
type SessionArgs = { subagent?: boolean; name?: string; prompt?: string; mode?: string; model?: string; in_foreground?: boolean; foreground?: boolean };

/** `subagent`: the object of an earlier harness's calls, kept in stored sessions: a subagent's start. */
type TaskStartArgs = {
  command?: { command?: string; name?: string; timeout_seconds?: number | null; timeout_s?: number | null };
  session?: SessionArgs;
  subagent?: Omit<SessionArgs, "subagent">;
};


type ResultLike = { content: { type: string; text?: string }[]; details?: unknown };

/** The task tools whose result is drawn as their YAML (`task_start` has its call drawn too). */
export const TASK_TOOLS: ReadonlySet<string> = new Set([
  "task_list",
  "task_get",
  "task_send",
  "task_stop",
  "task_handle_result_in_plan",
  "task_output",
  "output_get",
  "event_list",
  "event_get",
  "session_list",
  "transcript_list",
  "transcript_get",
]);

/** A task tool's result: its text whole, highlighted as YAML; an error in the error color. */
function yamlResult(result: ResultLike, theme: Theme, isError: boolean): Component {
  const text = result.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
  return new Text(isError ? theme.fg("error", text) : highlightCode(text, "yaml").join("\n"), 0, 0);
}

/** The other task tools' renderers: their own (or pi's) call, the result as YAML whole. */
export function taskToolRenderers(next: ToolRenderers | undefined): ToolRenderers {
  return {
    ...next,
    renderResult: (result: ResultLike, _options: ToolRenderResultOptions, theme: Theme, context: { isError: boolean }) => yamlResult(result, theme, context.isError),
  } as ToolRenderers;
}

export const taskRenderers = {
  renderCall(args: TaskStartArgs, theme: Theme): Component {
    const title = theme.fg("toolTitle", theme.bold("task_start "));
    // a session: a subagent's `@name`, a session of the workspace's `session <name>`
    const session = args.session ?? (args.subagent !== undefined ? { ...args.subagent, subagent: true } : undefined);
    if (session !== undefined) {
      const how = [session.mode, session.model, (session.in_foreground ?? session.foreground) === true ? "foreground" : undefined].filter((part): part is string => part !== undefined);
      const named = session.subagent === false ? `session ${session.name ?? ""}` : `@${session.name ?? ""}`;
      return new Text(
        [
          `${title}${theme.fg("accent", named)}${how.length > 0 ? theme.fg("muted", ` · ${how.join(" · ")}`) : ""}`,
          ...(session.prompt !== undefined && session.prompt !== "" ? [theme.fg("toolOutput", session.prompt)] : []),
        ].join("\n"),
        0,
        0,
      );
    } else {
      const notes = [args.command?.name, timeoutLabel(args.command?.timeout_seconds !== undefined ? args.command.timeout_seconds : args.command?.timeout_s)].filter((part): part is string => part !== undefined);
      const said = notes.length > 0 ? theme.fg("muted", ` · ${notes.join(" · ")}`) : "";
      return new Text(`${title}${theme.fg("accent", args.command?.command ?? "")}${said}`, 0, 0);
    }
  },

  renderResult(result: ResultLike, options: ToolRenderResultOptions, theme: Theme, context: { isError: boolean }): Component {
    const foreground = (result.details as { foreground?: boolean } | undefined)?.foreground === true;
    const container = new Container();
    if (foreground && !context.isError && !options.expanded) {
      return container; // its transcript, drawn in the lane below, says it
    } else {
      container.addChild(yamlResult(result, theme, context.isError));
      return container;
    }
  },
};
