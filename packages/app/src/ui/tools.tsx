// What a tool's row shows in the app, built from the call's arguments and the result's details (the
// hub sends no drawing): the title in the TUI's words — pi's for its tools, harness's for its own —
// then the body each tool calls for: code highlighted by the file's language (read, write), a diff in
// one column (edit), a task's facts in a line with its YAML a click away (the task tools), the script
// and its nested calls (codemode); any other tool as pi draws one it does not know: its name, its
// arguments as `key=value` on one line.

import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { timeoutLabel } from "#protocol/task-labels.ts";
import { useTheme } from "../theme/theme.tsx";
import { Code, languageOf } from "./Code.tsx";
import { T } from "./primitives.tsx";

type Args = Record<string, unknown>;

/** A tool's title: its bold part (the name, or bash's whole prompt) and the rest, in the TUI's words. */
export type ToolTitle = { head: string; rest: string };

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** pi's read range: `:start` or `:start-end` (formatReadLineRange). */
function readRange(offset: unknown, limit: unknown): string {
  const start = typeof offset === "number" ? offset : offset === undefined || offset === null ? 1 : undefined;
  if ((offset === undefined || offset === null) && (limit === undefined || limit === null)) {
    return "";
  } else if (start === undefined) {
    return "";
  } else if (typeof limit !== "number") {
    return `:${start}`;
  } else {
    return `:${start}-${start + limit - 1}`;
  }
}

/** pi's collapsed arguments of a tool it has no renderer for: `key=value` pairs, cut at 100 characters. */
function pairsOf(args: Args): string {
  const pairs = Object.entries(args)
    .map(([key, value]) => `${key}=${JSON.stringify(value) ?? String(value)}`)
    .join(" ");
  return pairs.length > 100 ? `${pairs.slice(0, 97)}...` : pairs;
}

export function toolTitle(name: string, args: Args): ToolTitle {
  switch (name) {
    case "read":
      return { head: "read", rest: `${str(args.file_path) ?? str(args.path) ?? ""}${readRange(args.offset, args.limit)}` };
    case "write":
    case "edit":
      return { head: name, rest: str(args.path) ?? "" };
    case "ls":
      return { head: "ls", rest: `${str(args.path) || "."}${args.limit !== undefined ? ` (limit ${String(args.limit)})` : ""}` };
    case "bash": {
      // `timeout`: an earlier harness's calls, kept in stored sessions
      const seconds = args.timeout_seconds ?? args.timeout;
      const timeout = typeof seconds === "number" && seconds > 0 ? ` (timeout ${seconds}s)` : "";
      return { head: `$ ${str(args.command) ?? ""}`, rest: timeout.trim() };
    }
    case "grep":
      return {
        head: "grep",
        rest: `/${str(args.pattern) ?? ""}/ in ${str(args.path) || "."}${str(args.glob) !== undefined ? ` (${str(args.glob)})` : ""}${args.limit !== undefined ? ` limit ${String(args.limit)}` : ""}`,
      };
    case "find":
      return { head: "find", rest: `${str(args.pattern) ?? ""} in ${str(args.path) || "."}${args.limit !== undefined ? ` (limit ${String(args.limit)})` : ""}` };
    case "display_file": {
      // `offset` and `limit`: an earlier harness's calls, kept in stored sessions
      const range =
        args.first_line !== undefined || args.last_line !== undefined
          ? `:${String(args.first_line ?? "")}-${String(args.last_line ?? "")}`
          : args.offset !== undefined || args.limit !== undefined
            ? `:${String(args.offset ?? 1)}${args.limit !== undefined ? `+${String(args.limit)}` : ""}`
            : "";
      return { head: "display_file", rest: `${str(args.path) ?? ""}${range}` };
    }
    case "task_start": {
      // a session: a subagent's `@name`, a session of the workspace's `session <name>`; `subagent`: an earlier harness's calls, a subagent's start
      const session =
        typeof args.session === "object" && args.session !== null
          ? (args.session as Args)
          : typeof args.subagent === "object" && args.subagent !== null
            ? { ...(args.subagent as Args), subagent: true }
            : undefined;
      const command = typeof args.command === "object" && args.command !== null ? (args.command as Args) : undefined;
      if (session !== undefined) {
        const how = [str(session.mode), str(session.model), (session.in_foreground ?? session.foreground) === true ? "foreground" : undefined].filter((part): part is string => part !== undefined);
        const named = session.subagent === false ? `session ${str(session.name) ?? ""}` : `@${str(session.name) ?? ""}`;
        return { head: "task_start", rest: `${named}${how.length > 0 ? ` · ${how.join(" · ")}` : ""}` };
      } else {
        // `timeout_s`: an earlier harness's calls
        const notes = [str(command?.name), timeoutLabel((command?.timeout_seconds !== undefined ? command.timeout_seconds : command?.timeout_s) as number | null | undefined)].filter((part): part is string => part !== undefined);
        return { head: "task_start", rest: `${str(command?.command)?.split("\n")[0] ?? ""}${notes.length > 0 ? ` · ${notes.join(" · ")}` : ""}` };
      }
    }
    case "codemode":
      return { head: "codemode", rest: "" };
    default:
      return { head: name, rest: pairsOf(args) };
  }
}

/** The task tools whose result is their YAML (the TUI shows it whole). */
export const TASK_TOOLS: ReadonlySet<string> = new Set([
  "task_start",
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

/** A task as a result's details give it: this harness's names, or an earlier one's (`result`, `seconds`, `exitCode`) in stored sessions. */
type TaskFacts = { id?: unknown; state?: unknown; result?: unknown; wall_time_seconds?: unknown; seconds?: unknown; facts?: { exit_code?: unknown; exitCode?: unknown } };

type EventFacts = { id?: unknown; source?: unknown; task?: { id?: unknown } };

/** A task tool's result in one line: the task's id, state and result, its time and exit code; an event's id, source and task; a list's count. */
export function taskSummary(details: unknown): string {
  const value = (typeof details === "object" && details !== null ? details : {}) as {
    task?: TaskFacts;
    event?: EventFacts;
    tasks?: unknown[];
    events?: unknown[];
    session?: unknown;
    sessions?: unknown[];
    rows?: unknown[];
  };
  const task = value.task;
  const event = value.event;
  const parts = [
    ...(event !== undefined ? [str(event.id), str(event.source), str(event.task?.id)] : []),
    ...(task !== undefined
      ? [
          str(task.id),
          str(task.result) ?? str(task.state),
          typeof (task.wall_time_seconds ?? task.seconds) === "number" ? `${String(task.wall_time_seconds ?? task.seconds)}s` : undefined,
          (task.facts?.exit_code ?? task.facts?.exitCode) !== undefined ? `exit ${String(task.facts?.exit_code ?? task.facts?.exitCode)}` : undefined,
        ]
      : []),
    Array.isArray(value.tasks) ? `${value.tasks.length} task${value.tasks.length === 1 ? "" : "s"}` : undefined,
    Array.isArray(value.events) ? `${value.events.length} event${value.events.length === 1 ? "" : "s"}` : undefined,
    Array.isArray(value.sessions) ? `${value.sessions.length} session${value.sessions.length === 1 ? "" : "s"}` : undefined,
    Array.isArray(value.rows) ? `${value.rows.length} row${value.rows.length === 1 ? "" : "s"}` : undefined,
    typeof value.session === "object" && value.session !== null ? `session ${String((value.session as { name?: unknown; id?: unknown }).name ?? (value.session as { id?: unknown }).id ?? "")}` : undefined,
  ].filter((part): part is string => part !== undefined && part !== "");
  return parts.join(" · ");
}

/** A task tool's result: its summary line; a click shows its YAML whole, highlighted. */
export function TaskResult({ text, details, failed }: { text: string; details: unknown; failed: boolean }) {
  const [open, setOpen] = useState(failed);
  const summary = taskSummary(details);
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel="the task's YAML" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
        <T zone="chat" color="muted">
          {`${open ? "▾" : "▸"} ${summary !== "" ? summary : "result"}`}
        </T>
      </Pressable>
      {open ? failed ? <T zone="chat" color="error" selectable>{text}</T> : <Code text={text} language="yaml" /> : null}
    </View>
  );
}

/** A file's content as code in its language; `first` lines unless shown whole, the rest said. */
export function FileCode({ text, path, whole, first }: { text: string; path: string | undefined; whole: boolean; first: number }) {
  const lines = text.split("\n");
  const cut = !whole && lines.length > first;
  return (
    <View>
      <Code text={cut ? lines.slice(0, first).join("\n") : text} language={languageOf(path)} />
      {cut ? (
        <T zone="chat" color="muted">
          {`... ${lines.length - first} more lines`}
        </T>
      ) : null}
    </View>
  );
}

type NestedCall = { name?: unknown; args?: unknown; durationMs?: unknown; status?: unknown; error?: unknown };

/** A codemode call: its script highlighted, then its nested calls (✓, ✗ or a pending mark, the name, the arguments, the time). */
export function CodemodeBody({ code, details, children }: { code: string; details: unknown; children?: ReactNode }) {
  const theme = useTheme();
  const calls = ((typeof details === "object" && details !== null ? (details as { calls?: unknown }).calls : undefined) ?? []) as NestedCall[];
  return (
    <View style={{ gap: 2 }}>
      {code !== "" ? <Code text={code.trimEnd()} language="javascript" /> : null}
      {calls.length > 0 ? (
        <View accessibilityLabel="nested calls">
          {calls.map((call, index) => {
            // pi's marks: running …, ok ✓, error ✗, cancelled ⊘
            const mark = call.status === "ok" ? "✓" : call.status === "error" ? "✗" : call.status === "cancelled" ? "⊘" : "…";
            const color = mark === "✓" ? theme.colors.success : mark === "✗" ? theme.colors.error : mark === "…" ? theme.colors.warning : theme.colors.muted;
            // whole: a call's arguments wrap, never cut
            return (
              <T key={index} zone="chat">
                <T zone="chat" style={{ color }}>
                  {`${mark} `}
                </T>
                <T zone="chat" color="toolTitle">
                  {str(call.name) ?? ""}
                </T>
                <T zone="chat" color="muted">
                  {typeof call.args === "string" && call.args !== "" ? ` ${call.args}` : ""}
                </T>
                <T zone="chat" color="dim">
                  {typeof call.durationMs === "number" ? ` ${(call.durationMs / 1000).toFixed(1)}s` : ""}
                </T>
              </T>
            );
          })}
        </View>
      ) : null}
      {children}
    </View>
  );
}
