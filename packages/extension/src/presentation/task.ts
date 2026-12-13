// The `task_start` rows: the call shows what starts — a command with its timeout (or that it runs
// until stopped), or a subagent's `@name` with its mode, model and task — and the result its YAML. A subagent's task in the foreground has its
// transcript drawn below the call, ending with its last message: collapsed, its row shows only
// the call (an error always), expanded the result.

import type { Theme, ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import { Container, Text, type Component } from "@earendil-works/pi-tui";

type TaskStartArgs = {
  command?: { command?: string; name?: string; timeout_s?: number | null };
  subagent?: { name?: string; prompt?: string; mode?: string; model?: string; foreground?: boolean };
};

/** A command's timeout as its row shows it: `≤ 90s`, `≤ 10m`, `≤ 1h30m`; none: until stopped. */
export function timeoutLabel(seconds: number | null | undefined): string | undefined {
  if (seconds === null) {
    return "until stopped";
  } else if (seconds === undefined) {
    return undefined; // a call of an earlier version: no timeout said
  } else if (seconds < 120) {
    return `≤ ${seconds}s`;
  } else if (seconds < 3600) {
    return `≤ ${Math.round(seconds / 60)}m`;
  } else {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.round((seconds % 3600) / 60);
    return `≤ ${hours}h${minutes > 0 ? `${minutes}m` : ""}`;
  }
}

type ResultLike = { content: { type: string; text?: string }[]; details?: unknown };

export const taskRenderers = {
  renderCall(args: TaskStartArgs, theme: Theme): Component {
    const title = theme.fg("toolTitle", theme.bold("task_start "));
    if (args.subagent !== undefined) {
      const how = [args.subagent.mode, args.subagent.model, args.subagent.foreground === true ? "foreground" : undefined].filter(
        (part): part is string => part !== undefined,
      );
      return new Text(
        [
          `${title}${theme.fg("accent", `@${args.subagent.name ?? ""}`)}${how.length > 0 ? theme.fg("muted", ` · ${how.join(" · ")}`) : ""}`,
          ...(args.subagent.prompt !== undefined && args.subagent.prompt !== "" ? [theme.fg("toolOutput", args.subagent.prompt)] : []),
        ].join("\n"),
        0,
        0,
      );
    } else {
      const notes = [args.command?.name, timeoutLabel(args.command?.timeout_s)].filter((part): part is string => part !== undefined);
      const said = notes.length > 0 ? theme.fg("muted", ` · ${notes.join(" · ")}`) : "";
      return new Text(`${title}${theme.fg("accent", args.command?.command ?? "")}${said}`, 0, 0);
    }
  },

  renderResult(result: ResultLike, options: ToolRenderResultOptions, theme: Theme, context: { isError: boolean }): Component {
    const text = result.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
    const foreground = (result.details as { foreground?: boolean } | undefined)?.foreground === true;
    const container = new Container();
    if (foreground && !context.isError && !options.expanded) {
      return container; // its transcript, drawn in the lane below, says it
    } else {
      container.addChild(new Text(theme.fg(context.isError ? "error" : "toolOutput", text), 0, 0));
      return container;
    }
  },
};
