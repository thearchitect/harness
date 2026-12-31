// The transcript in the chat zone: user messages, answers (thinking, Markdown, tool rows with their
// results), the operator's commands, extensions' messages, harness's mode chips and finish banners,
// summaries; the answer in flight at the end. Virtual: the client's model of where the transcript is
// seen (transcript-viewport.ts) names the rows to draw and the room of the others; the view follows
// new ones until the user scrolls up, then "Jump to latest" brings it back.

import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentRef, type ReactNode } from "react";
import * as Clipboard from "expo-clipboard";
import { Platform, Pressable, ScrollView, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { gapText, type AgentModel, type Message, type ToolRun, type TranscriptItem } from "#client/model/agent-model.ts";
import { sameSight, TranscriptViewport, type Sight } from "#client/model/transcript-viewport.ts";
import type { ScrollAnchor } from "#client/workbench/view-state.ts";
import { drawnLive } from "#client/workbench/thinking.ts";
import type { SearchView } from "#client/workbench/workbench.ts";
import { columnWidths, TABLE_NARROW, TABLE_SHARE } from "#client/model/tables.ts";
import { matchOffset, paintSearch } from "./search-marks";
import { CLOCK_TICK_MS, formatDuration } from "#client/spinner.ts";
import { MODE_TEXT, readRunMode } from "#protocol/modes.ts";
import { sentFrom } from "#protocol/entry-types.ts";
import type { Lane } from "#protocol/state.ts";
import { charWidth, lineHeight, useTheme, type Token } from "../theme/theme.tsx";
import { layoutHeight, ownScrolling } from "./web-events";

/** Lines of the page before kept in sight when PgUp/PgDn turn it (the TUI's too). */
const PAGE_OVERLAP = 4;

/** The main transcript's page turner, while one shows (App's PgUp/PgDn). */
export const transcriptPager: { current: ((move: TranscriptMove) => void) | undefined } = { current: undefined };

/** A page up (-1) or down (1), the beginning or the end. */
export type TranscriptMove = -1 | 1 | "top" | "bottom";
import { Markdown } from "./Markdown.tsx";
import { displayDetailsOf, DisplayView, DocumentBlock, ZoomableImage } from "./DisplayView.tsx";
import { Button, T } from "./primitives.tsx";
import { CodemodeBody, FileCode, TaskResult, TASK_TOOLS, toolTitle } from "./tools.tsx";
import { Scrollable } from "./Scrollable";
import { DETAIL_TYPES, entryValue } from "#protocol/documents/entries.ts";

type Block = { type: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: unknown; data?: string; mimeType?: string };

function blocksOf(content: unknown): Block[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]) : [];
}

function textOf(content: unknown): string {
  return blocksOf(content)
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n");
}

/**
 * The most telling argument of a tool call, for its row's title (task_start's: its command, its
 * subagent's `@name` or its session's `session <name>`; an earlier harness's `subagent` object a
 * subagent's start; a session named by its id).
 */
export function argumentSummary(args: unknown): string {
  const record = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  const command = typeof record.command === "object" && record.command !== null ? (record.command as { command?: unknown }).command : record.command;
  const started = typeof record.session === "object" && record.session !== null ? (record.session as { subagent?: unknown; name?: unknown }) : typeof record.subagent === "object" && record.subagent !== null ? { ...(record.subagent as { name?: unknown }), subagent: true } : undefined;
  const session = started === undefined ? record.session : started.subagent === false ? `session ${String(started.name ?? "")}` : `@${String(started.name ?? "")}`;
  const first = record.path ?? command ?? session ?? record.pattern ?? record.query ?? record.url ?? record.file ?? record.code ?? record.description;
  return typeof first === "string" ? first.split("\n")[0]?.slice(0, 160) ?? "" : "";
}

type Row =
  | { kind: "item"; key: string; item: TranscriptItem }
  /** `owner`: the message that made the call (the block a search's match names). */
  | { kind: "tool"; key: string; owner: string; call: Block; result: Message | undefined; live: ToolRun | undefined; lane?: Lane }
  | { kind: "streaming"; key: string; message: Message; lane?: Lane };

/** A foreground subagent's row: drawn with its mark on the left. */
function laneOf(row: Row): Lane | undefined {
  return row.kind === "item" ? (row.item.kind !== "local" && row.item.kind !== "gap" ? row.item.lane : undefined) : row.lane;
}

/** Whether an item has a row of its own (an empty row would still take a gap). */
function drawn(item: TranscriptItem): boolean {
  switch (item.kind) {
    case "message":
      return ["user", "assistant", "bashExecution", "custom"].includes(item.message.role);
    case "custom":
      return item.customType === "harness-finished";
    case "compaction":
    case "branch":
    case "local":
    case "document":
    case "notice":
    case "gap":
      return true;
    default:
      throw new Error(`unknown transcript item: ${JSON.stringify(item satisfies never)}`);
  }
}

/** Columns two characters apart, as in the TUI. */
const INTRO_GAP = 2;

/**
 * A table of the session's intro (the client's own, grey), as the TUI draws it: `tableWidth` of
 * the width, its columns as `columnWidths` says (shared by its tables, so they start alike); a
 * value on one line cut with `…`, but the wrapping column's (a command's description), which goes
 * on within its column. In a browser the page lays it out itself (CSS in `ch`: the same frame as a
 * resize); a phone measures its width first.
 */
function IntroBlock({ item }: { item: TranscriptItem & { kind: "local" } }) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const char = charWidth(theme.chat);
  const all = [item.head, ...item.rows];
  const web = Platform.OS === "web";
  const measured = columnWidths(item, Math.floor(width / char), INTRO_GAP).map((columns) => columns * char);
  const cellStyle = (column: number) =>
    !web
      ? { width: measured[column] }
      : column === item.flex
        ? { flex: 1, minWidth: 0 }
        : { width: `${item.widths[column] ?? 0}ch` as never, maxWidth: "40%" as never, flexShrink: 0 };
  return (
    // its head says what it is: its title names it to the reader of the page alone
    <View
      accessibilityLabel={item.title}
      onLayout={web ? undefined : (event) => setWidth(event.nativeEvent.layout.width)}
      style={web ? { width: `max(${TABLE_SHARE * 100}%, min(100%, ${TABLE_NARROW}ch))` as never } : undefined}
    >
      {all.map((cells, index) => (
        <View key={index} style={{ flexDirection: "row", gap: INTRO_GAP * char }}>
          {cells.map((cell, column) => (
            <T key={column} zone="chat" color="muted" bold={index === 0} selectable lines={index > 0 && column === item.wrap ? undefined : 1} style={cellStyle(column)}>
              {cell}
            </T>
          ))}
        </View>
      ))}
      {item.errors.map((error, index) => (
        <T key={`error:${index}`} zone="chat" color="error" selectable>
          {`✗ ${error}`}
        </T>
      ))}
      {item.footer.map((note, index) => (
        <T key={`note:${index}`} zone="chat" color="dim" selectable>
          {note}
        </T>
      ))}
    </View>
  );
}

/**
 * The transcript as rows: each tool call with its result, tool results not on their own. A row
 * keeps its object while what it shows is the same (`known`, by key): its view is memoized on it,
 * so a new entry or a piece of the stream draws its own row alone.
 */
function rowsOf(agent: AgentModel, known: { current: Map<string, Row> }): Row[] {
  // only the rows drawn now are kept: those the window let go go with it
  const kept = known.current;
  const next = new Map<string, Row>();
  known.current = next;
  const rows: Row[] = [];
  const same = (row: Row): Row => {
    const old = kept.get(row.key);
    const unchanged =
      old !== undefined &&
      ((old.kind === "item" && row.kind === "item" && old.item === row.item) ||
        (old.kind === "tool" && row.kind === "tool" && old.call === row.call && old.result === row.result && old.live === row.live && row.live === undefined));
    const result = unchanged ? old : row;
    next.set(row.key, result);
    return result;
  };
  for (const item of agent.items) {
    if (!drawn(item)) {
      continue; // tool results are drawn in their call's row; other entries are not drawn
    } else if (item.kind === "message" && item.message.role === "assistant") {
      rows.push(same({ kind: "item", key: item.key, item }));
      for (const call of blocksOf(item.message.content).filter((block) => block.type === "toolCall")) {
        rows.push(same({ kind: "tool", key: `${item.key}:${call.id}`, owner: item.key, call, result: agent.toolResult(String(call.id)), live: agent.tools.get(String(call.id)), ...(item.lane !== undefined ? { lane: item.lane } : {}) }));
      }
    } else {
      rows.push(same({ kind: "item", key: item.key, item }));
    }
  }
  return rows;
}

/** The block a row belongs to (what a search's match names): a tool row's, its message's. */
function ownerOf(row: Row): string {
  return row.kind === "tool" ? row.owner : row.key;
}

/**
 * A row with the search's bar (the current match, `accent`, on the left) and its block's key for
 * the page's marks; a click on a matching row makes it the current match.
 */
const MarkedRow = memo(function MarkedRow({ row, expanded, current, matching, onChoose, onDownload }: { row: Row; expanded: boolean; current: boolean; matching: boolean; onChoose: (key: string) => void; onDownload: (path: string, name: string) => void }) {
  const theme = useTheme();
  const lane = laneOf(row);
  // the current match's bar wins over a lane's mark; a lane's mark spans the gaps between its rows
  const style = current
    ? { borderLeftWidth: 3, borderColor: theme.colors.accent, paddingLeft: 4 }
    : lane !== undefined
      ? { borderLeftWidth: 3, borderColor: theme.colors.accent, paddingLeft: 4, marginVertical: -4, paddingVertical: 4 }
      : undefined;
  const marks = { ...({ dataSet: { searchKey: ownerOf(row) } } as object), style };
  // a press only where it means something: the row's own buttons work as ever
  return matching && !current ? (
    <Pressable onPress={() => onChoose(ownerOf(row))} {...marks}>
      <RowView row={row} expanded={expanded} onDownload={onDownload} />
    </Pressable>
  ) : (
    <View {...marks}>
      <RowView row={row} expanded={expanded} onDownload={onDownload} />
    </View>
  );
});

/** One row's view, drawn again only when its row (or the expansion) changes. */
const RowView = memo(function RowView({ row, expanded, onDownload }: { row: Row; expanded: boolean; onDownload: (path: string, name: string) => void }) {
  switch (row.kind) {
    case "tool":
      return <ToolRow call={row.call} result={row.result} live={row.live} expanded={expanded} onDownload={onDownload} />;
    case "streaming":
      return <Assistant message={drawnLive(row.message)} rowKey={row.key} live />;
    case "item":
      return <ItemView item={row.item} />;
    default:
      throw new Error(`unknown row: ${JSON.stringify(row satisfies never)}`);
  }
});

/** What send_file's result offers (extension/tools/send_file.ts). */
type SentFile = { path: string; name: string; size: number; comment: string };

function sentFileOf(result: Message | undefined): SentFile | undefined {
  // read through its format (protocol/documents/entries.ts): one this client does not read shows as text
  return result?.isError !== true ? entryValue<typeof DETAIL_TYPES.sendFile.schema, SentFile>(DETAIL_TYPES.sendFile, result?.details) : undefined;
}

/** A file the agent sent: its comment and a button that brings it to this device. */
function SentFileRow({ file, onDownload }: { file: SentFile; onDownload: (path: string, name: string) => void }) {
  const theme = useTheme();
  return (
    <View style={{ backgroundColor: theme.colors.toolSuccessBg, paddingHorizontal: 8, paddingVertical: 4, gap: 4 }}>
      <T zone="chat" selectable>
        {file.comment}
      </T>
      <View style={{ flexDirection: "row" }}>
        <Button label={`Download ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`} onPress={() => onDownload(file.path, file.name)} />
      </View>
    </View>
  );
}

export function ToolRow({ call, result, live, expanded, onDownload }: { call: Block; result: Message | undefined; live: ToolRun | undefined; expanded: boolean; onDownload: (path: string, name: string) => void }) {
  const theme = useTheme();
  const sent = call.name === "send_file" ? sentFileOf(result) : undefined;
  if (sent !== undefined) {
    return <SentFileRow file={sent} onDownload={onDownload} />;
  } else {
    // every other tool: its title, arguments and output
  }
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  const shown = open ?? expanded;
  const done = result !== undefined;
  const failed = result?.isError === true;
  const background: Token = !done ? "toolPendingBg" : failed ? "toolErrorBg" : "toolSuccessBg";
  const output = done ? blocksOf(result.content) : blocksOf((live?.partialResult as { content?: unknown } | undefined)?.content);
  // a bash call's row shows what its details say (the model's answer is the content), as the TUI's does
  const bash = call.name === "bash" && done ? entryValue(DETAIL_TYPES.bash, result.details) : undefined;
  const text =
    bash?.shown !== undefined
      ? [bash.shown, ...(bash.fullOutputPath !== undefined ? [`[Full output: ${bash.fullOutputPath}]`] : [])].join("\n\n")
      : output
          .filter((block) => block.type === "text")
          .map((block) => block.text ?? "")
          .join("\n");
  const lines = text.split("\n");
  const preview = shown ? text : lines.slice(-6).join("\n");
  // a foreground subagent's transcript is drawn below its call: its result only opened (or its error)
  const details = ((done ? result : live?.partialResult) as { details?: { foreground?: boolean } } | undefined)?.details;
  const quiet = call.name === "task_start" && details?.foreground === true && !failed && !shown;
  // display_file: the file itself, always whole (showing it is the point of the call), as the TUI does
  const shownFile = call.name === "display_file" && done && !failed ? displayDetailsOf(result.details) : undefined;
  const args = (typeof call.arguments === "object" && call.arguments !== null ? call.arguments : {}) as Record<string, unknown>;
  const name = call.name ?? "tool";
  const title = toolTitle(name, args);
  const path = typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : undefined;
  // the tools whose body is their own: their arguments are in it, not a JSON of them
  const own = name === "edit" || name === "write" || name === "codemode" || name === "bash" || TASK_TOOLS.has(name);
  const resultDetails = done ? result.details : (live?.partialResult as { details?: unknown } | undefined)?.details;
  return (
    <View style={{ backgroundColor: theme.colors[background], paddingHorizontal: 8, paddingVertical: 3 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${name} ${argumentSummary(call.arguments)}`} accessibilityState={{ expanded: shown }} onPress={() => setOpen(!shown)}>
        <T zone="chat" color="toolTitle" lines={shown ? undefined : 1}>
          <T zone="chat" bold>
            {title.head}
          </T>
          {title.rest !== "" ? ` ${title.rest}` : ""}
        </T>
      </Pressable>
      {name === "edit" && editsOf(call) !== undefined ? (
        <DiffView edits={editsOf(call) ?? []} />
      ) : name === "write" && typeof args.content === "string" ? (
        <FileCode text={args.content} path={path} whole={shown} first={10} />
      ) : shown && !own ? (
        <T zone="chat" color="dim" selectable>
          {JSON.stringify(call.arguments, null, 2)}
        </T>
      ) : null}
      {name === "codemode" ? <CodemodeBody code={typeof args.code === "string" ? args.code : ""} details={resultDetails} /> : null}
      {shownFile !== undefined ? (
        <DisplayView details={shownFile} />
      ) : TASK_TOOLS.has(name) && done && !quiet ? (
        <TaskResult text={text} details={result.details} failed={failed} />
      ) : name === "read" && done && !failed && text !== "" ? (
        <FileCode text={text} path={path} whole={shown} first={10} />
      ) : text !== "" && !quiet ? (
        <T zone="chat" color="toolOutput" selectable>
          {!shown && lines.length > 6 ? `… ${lines.length - 6} more lines\n` : ""}
          {preview}
        </T>
      ) : null}
      {shown && text !== "" ? (
        <View style={{ flexDirection: "row" }}>
          <Button label="Copy the output" onPress={() => void Clipboard.setStringAsync(text)} />
        </View>
      ) : null}
      {output
        .filter((block) => block.type === "image" && block.data !== undefined)
        .map((block, index) => (
          <ZoomableImage key={index} uri={`data:${block.mimeType};base64,${block.data}`} />
        ))}
      <ToolTime live={live} result={done ? result : undefined} />
    </View>
  );
}

/** A tool's time, as pi's rows show it: `Elapsed 4.2s` while it runs (each second), `Took 4.2s` once done. */
function ToolTime({ live, result }: { live: ToolRun | undefined; result: Message | undefined }) {
  const running = result === undefined && live?.startedAt !== undefined;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (running) {
      const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
      return () => clearInterval(timer);
    } else {
      return undefined; // nothing to count
    }
  }, [running]);
  const took = typeof result?.durationMs === "number" ? result.durationMs : undefined;
  const text = took !== undefined ? `Took ${formatDuration(took)}` : running && live?.startedAt !== undefined ? `Elapsed ${formatDuration(Math.max(now, live.startedAt) - live.startedAt)}` : undefined;
  // the theme's muted: dim is not readable on a tool's background
  return text !== undefined ? (
    <T zone="chat" color="muted">
      {text}
    </T>
  ) : null;
}

type Edit = { path: string; oldText: string; newText: string };

/** The replacements of an `edit` call (one or several), or a `write`'s whole content as added lines. */
function editsOf(call: Block): Edit[] | undefined {
  const args = (typeof call.arguments === "object" && call.arguments !== null ? call.arguments : {}) as { path?: unknown; edits?: unknown; oldText?: unknown; newText?: unknown; content?: unknown };
  const path = typeof args.path === "string" ? args.path : "";
  if (call.name === "edit" && Array.isArray(args.edits)) {
    return (args.edits as { oldText?: unknown; newText?: unknown }[]).map((edit) => ({ path, oldText: String(edit.oldText ?? ""), newText: String(edit.newText ?? "") }));
  } else if (call.name === "edit" && typeof args.oldText === "string") {
    return [{ path, oldText: args.oldText, newText: String(args.newText ?? "") }];
  } else if (call.name === "write" && typeof args.content === "string") {
    return [{ path, oldText: "", newText: args.content }];
  } else {
    return undefined;
  }
}

const DIFF_LINES = 60;

/** Removed and added lines, in one column as the TUI's diff. */
function DiffView({ edits }: { edits: Edit[] }) {
  const lines = (text: string, prefix: string): string[] => (text === "" ? [] : text.split("\n").map((line) => `${prefix} ${line}`));
  return (
    <View accessibilityLabel="diff" style={{ gap: 4, paddingVertical: 2 }}>
      {edits.map((edit, index) => {
        const removed = lines(edit.oldText, "-").slice(0, DIFF_LINES);
        const added = lines(edit.newText, "+").slice(0, DIFF_LINES);
        return (
          <View key={index}>
            {removed.length > 0 ? (
              <T zone="chat" color="toolDiffRemoved" selectable>
                {removed.join("\n")}
              </T>
            ) : null}
            <T zone="chat" color="toolDiffAdded" selectable>
              {added.join("\n")}
            </T>
          </View>
        );
      })}
    </View>
  );
}

/** An answer: `rowKey` its row's (the same from its first token to its end), `live` while it is written. */
function Assistant({ message, rowKey, live }: { message: Message; rowKey: string; live: boolean }) {
  const blocks = blocksOf(message.content);
  return (
    <View style={{ gap: 4 }}>
      {blocks.map((block, index) =>
        block.type === "thinking" && (block.thinking ?? "") !== "" ? (
          <T key={index} zone="chat" color="thinkingText" italic selectable>
            {block.thinking}
          </T>
        ) : block.type === "text" && (block.text ?? "") !== "" ? (
          <Markdown key={index} source={block.text ?? ""} placed={{ key: `${rowKey}/${index}`, live }} />
        ) : null,
      )}
      {message.stopReason === "error" ? (
        <T zone="chat" color="error">
          {String(message.errorMessage ?? "the model failed")}
        </T>
      ) : message.stopReason === "aborted" ? (
        <T zone="chat" color="warning">
          stopped
        </T>
      ) : null}
    </View>
  );
}

function ItemView({ item }: { item: TranscriptItem }) {
  const theme = useTheme();
  switch (item.kind) {
    case "message": {
      const message = item.message;
      switch (message.role) {
        case "user": {
          return (
            <View style={{ backgroundColor: theme.colors.userMessageBg, paddingHorizontal: 8, paddingVertical: 4 }}>
              <T zone="chat" color="userMessageText" selectable>
                {textOf(message.content)}
              </T>
            </View>
          );
        }
        case "assistant":
          return <Assistant message={message} rowKey={item.key} live={false} />;
        case "bashExecution": {
          const code = message.exitCode as number | undefined;
          const tone: Token = message.cancelled === true ? "toolPendingBg" : code === 0 ? "toolSuccessBg" : "toolErrorBg";
          return (
            <View style={{ backgroundColor: theme.colors[tone], paddingHorizontal: 8, paddingVertical: 3 }}>
              <T zone="chat" color="bashMode" bold>{`$ ${String(message.command)}`}</T>
              <T zone="chat" color="toolOutput" selectable>
                {String(message.output ?? "")}
              </T>
              {code !== undefined && code !== 0 ? <T zone="chat" color="error">{`exit ${code}`}</T> : null}
            </View>
          );
        }
        case "custom": {
          const from = sentFrom(message);
          if (from !== undefined) {
            // another session's message: the operator's look, its sender over it
            return (
              <View style={{ backgroundColor: theme.colors.userMessageBg, paddingHorizontal: 8, paddingVertical: 4 }}>
                <T zone="chat" color="muted">{`from ${from.name}`}</T>
                <T zone="chat" color="userMessageText" selectable>
                  {textOf(message.content)}
                </T>
              </View>
            );
          } else {
            // another extension's message: its type over its text
            return (
              <View style={{ backgroundColor: theme.colors.customMessageBg, paddingHorizontal: 8, paddingVertical: 3 }}>
                <T zone="chat" color="customMessageLabel" bold>
                  {String(message.customType ?? "message")}
                </T>
                <T zone="chat" color="customMessageText" selectable>
                  {textOf(message.content)}
                </T>
              </View>
            );
          }
        }
        default:
          return null; // tool results: in their call's row; others are not drawn
      }
    }
    case "custom":
      return <CustomEntry type={item.customType} data={item.data} />;
    case "compaction":
      return <Summary title={`compacted${item.tokensBefore !== undefined ? ` (${item.tokensBefore} tokens before)` : ""}`} text={item.summary} />;
    case "branch":
      return <Summary title="branch summary" text={item.summary} />;
    case "local":
      return <IntroBlock item={item} />;
    case "document":
      return <DocumentBlock item={item} />;
    case "notice":
      // what a request cost or lost: one line, as pi shows it
      return (
        <T zone="chat" color={item.level === "warning" ? "warning" : "dim"}>
          {item.text}
        </T>
      );
    case "gap":
      // entries outside the window (transcript-source.ts reads them as the view comes there): as high as their rows' estimate
      return (
        <View style={{ height: gapHeight(item, lineHeight(theme.chat)) - ROW_GAP }}>
          <T zone="chat" color="dim">
            {gapText(item)}
          </T>
        </View>
      );
    default:
      throw new Error(`unknown transcript item: ${JSON.stringify(item satisfies never)}`);
  }
}

function Summary({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
      <T zone="chat" color="muted">{`≡ ${title}`}</T>
      {open ? (
        <T zone="chat" color="muted" selectable>
          {text}
        </T>
      ) : null}
    </Pressable>
  );
}

/** harness's entries: the mode of a run and its finish banner; other extensions' entries are not drawn. */
function CustomEntry({ type, data }: { type: string; data: unknown }) {
  const record = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  // a mode of an earlier harness's entry read as it is now (SIMPLE as BUILD)
  const mode = readRunMode(record.mode);
  if (type === "harness-finished" && mode !== undefined) {
    const seconds = typeof record.durationMs === "number" ? (record.durationMs / 1000).toFixed(1) : "?";
    const cost = typeof record.costUsd === "number" ? record.costUsd.toFixed(3) : "0.000";
    return (
      <T zone="chat" color={record.interrupted === true ? "warning" : "dim"}>
        {`${record.interrupted === true ? MODE_TEXT[mode].interrupted : MODE_TEXT[mode].finished}  ${String(record.model ?? "")} • ${String(record.effort ?? "")} / ${seconds}s / $${cost}`}
      </T>
    );
  } else {
    return null;
  }
}

/** The room above the first row and after each. */
const ROW_GAP = 8;
/** The room above the first row: a row of the transcript's model of its own. */
const HEAD_ROW = "#head";

/**
 * A row's height until the page measures it: its least, a line of the chat's text and the room after
 * it. Short rather than tall: a row in sight taller than its estimate takes room below the view's top
 * row, which stays; one shorter would leave the view past the end, taken back to it.
 */
function estimateOf(line: number): number {
  return line + ROW_GAP;
}

/** A gap's height, always (it is never measured): a row's estimate for each of the rows it stands for, one at least. */
function gapHeight(gap: TranscriptItem & { kind: "gap" }, line: number): number {
  return Math.max(1, gap.rowCount) * estimateOf(line);
}

/** A row's place on the branch, or the places a gap stands for (the viewport tells what is in sight by them). */
function placeOf(agent: AgentModel, row: Row): { at?: number; span?: { from: number; to: number } } {
  const at = row.kind === "item" && row.item.kind !== "gap" ? agent.positionOf(row.key) : row.kind === "tool" ? agent.positionOf(row.owner) : undefined;
  return row.kind === "item" && row.item.kind === "gap" ? { span: { from: row.item.from, to: row.item.to } } : at !== undefined ? { at: Math.max(0, at) } : {};
}

/**
 * A row of the list, its height (the room after it included) told as it changes (onLayout, after the
 * frame); its node kept in `nodes`, read in the frame that lays it out where the page can (web).
 */
function Measured({ rowKey, onHeight, nodes, children }: { rowKey: string; onHeight: (key: string, height: number) => void; nodes: Map<string, unknown>; children: ReactNode }) {
  return (
    <View
      ref={(node) => {
        if (node !== null) {
          nodes.set(rowKey, node);
        } else {
          nodes.delete(rowKey);
        }
      }}
      onLayout={(event) => onHeight(rowKey, event.nativeEvent.layout.height)}
      style={{ paddingBottom: ROW_GAP }}
    >
      {children}
    </View>
  );
}

/**
 * A session's transcript. Where it is seen is the client's one model of it (transcript-viewport.ts):
 * this view draws the rows it names, between the room of the others, tells it the rows' heights as
 * the page measures them, and puts the page's scroll where it says — in the same frame. `anchor` is
 * where its tab left it (the end it followed, or the entry at its top): the model takes the view
 * there, waiting for the entry while it loads; `onAnchor` hears where it is as the operator scrolls.
 */
export function Transcript({
  agent,
  expanded,
  anchor,
  onAnchor,
  onSight,
  onDownload,
  search,
  open,
  restore,
  onChooseMatch,
  primary,
  reveal,
}: {
  agent: AgentModel;
  expanded: boolean;
  anchor?: ScrollAnchor;
  onAnchor?: (anchor: ScrollAnchor) => void;
  /** What the view shows, in places on the branch (the model's window follows it): told when it changed. */
  onSight?: (sight: Sight) => void;
  onDownload: (path: string, name: string) => void;
  /** The session's search, while it is open: what to mark, which blocks it opens, where to center. */
  search?: SearchView | undefined;
  /** Blocks opened one by one (a match left with Enter). */
  open?: string[] | undefined;
  /** Changes when the workbench puts the view back (`anchor`). */
  restore?: number;
  onChooseMatch?: (key: string) => void;
  /** The window's main transcript: PgUp/PgDn turn its pages. */
  primary?: boolean;
  /** An item to bring into sight at the top, once per `seq` (a document the help shows). */
  reveal?: { key: string; seq: number } | undefined;
}) {
  const theme = useTheme();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const line = lineHeight(theme.chat);
  // where the transcript is seen, this view's own (one per tab or subagent: its key), from the tab's
  // place; the session's model made anew (its agent following it) keeps it
  const [viewport] = useState(() => {
    const view = new TranscriptViewport();
    if (anchor !== undefined && anchor !== "follow") {
      view.jump({ key: anchor.key, offset: anchor.offset });
    } else {
      // the end, followed
    }
    return view;
  });
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [height, setHeight] = useState(0);
  /** Where this view last put the page's scroll: a scroll event elsewhere is the reader's. */
  const placed = useRef(0);
  const known = useRef(new Map<string, Row>());
  const settled = useMemo(() => rowsOf(agent, known), [agent, agent.items, agent.tools.size, agent.running]);
  // the message being written, and its calls with their arguments so far
  // the foreground subagent's while its caller waits in the call, in its lane
  // by the keys the item and its calls get at its end: the same rows from the first token on (the place in them kept)
  // the session's own message being written once the branch shown holds what it follows; else its lane's
  const shown = agent.streamingShown;
  const live = agent.streaming !== undefined ? (shown !== undefined ? { message: shown, lane: undefined } : undefined) : agent.laneStreaming;
  const liveKey = agent.streamingKey ?? "streaming";
  const rows = useMemo<Row[]>(
    () =>
      live !== undefined
        ? [
            ...settled,
            { kind: "streaming", key: liveKey, message: live.message, ...(live.lane !== undefined ? { lane: live.lane } : {}) },
            ...blocksOf(live.message.content)
              .filter((block) => block.type === "toolCall")
              .map((call): Row => ({ kind: "tool", key: `${liveKey}:${String(call.id)}`, owner: liveKey, call, result: undefined, live: agent.tools.get(String(call.id)), ...(live.lane !== undefined ? { lane: live.lane } : {}) })),
          ]
        : settled,
    [settled, shown, agent.streaming, agent.laneStreaming, liveKey],
  );
  // the model's rows: the room above the first, then the rows, each with its estimate until measured
  const rowsSet = useRef<{ view: TranscriptViewport; rows: Row[] } | undefined>(undefined);
  if (rowsSet.current?.view !== viewport || rowsSet.current.rows !== rows) {
    viewport.setRows([{ key: HEAD_ROW, estimate: ROW_GAP }, ...rows.map((row) => ({ key: row.key, estimate: row.kind === "item" && row.item.kind === "gap" ? gapHeight(row.item, line) : estimateOf(line), ...placeOf(agent, row) }))], agent.windowOrigin);
    rowsSet.current = { view: viewport, rows };
  } else {
    // the same rows
  }
  viewport.resize(height);
  /** The page's scroll where the model says, at once (in the frame being laid out). */
  const place = (): void => {
    const top = viewport.top;
    if (Math.abs(top - placed.current) >= 1) {
      placed.current = top;
      scroll.current?.scrollTo({ y: top, animated: false });
    } else {
      // there already (a scroll the reader is making goes on)
    }
  };
  useLayoutEffect(place);
  useEffect(() => ownScrolling((scroll.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.()), []);
  /** Where the reader is now, told to the tab (what is in sight is told after the frame). */
  const moved = (): void => {
    onAnchor?.(viewport.anchor);
    redraw();
  };
  // what the view shows, after each frame that changed it (and the first): its window follows it
  const told = useRef<Sight | undefined>(undefined);
  useLayoutEffect(() => {
    const sight = viewport.sight;
    if (sameSight(told.current, sight)) {
      // told already
    } else {
      told.current = sight;
      onSight?.(sight);
    }
  });
  // a row measured: the model knows its height, and the page's scroll moves with the rows above it
  const measured = (key: string, rowHeight: number): void => {
    if (viewport.setHeight(key, rowHeight)) {
      place();
      redraw();
    } else {
      // the height it had
    }
  };
  // the rows drawn, measured in the frame that lays them out (before it is painted, where the page can):
  // the rows they push away come into the next pass of the same frame
  const nodes = useRef(new Map<string, unknown>()).current;
  useLayoutEffect(() => {
    // the window's own height first: what is in sight is decided by it
    const own = layoutHeight((scroll.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.());
    if (own !== undefined && own !== height) {
      setHeight(own);
    } else {
      // known (or told by onLayout)
    }
    let changed = false;
    for (const [key, node] of nodes) {
      const rowHeight = layoutHeight(node);
      changed = (rowHeight !== undefined && viewport.setHeight(key, rowHeight)) || changed;
    }
    if (changed) {
      place();
      redraw();
    } else {
      // as the model has them
    }
  });
  // PgUp/PgDn (the chat's transcript.pageUp/pageDown): the window's transcript turns a page;
  // Ctrl+Home/End (transcript.top/bottom): to its beginning (its older entries loaded by the app
  // first), to its end following it again
  // registered in the commit that draws the transcript: a PgUp pressed as it appears turns its page
  useLayoutEffect(() => {
    if (primary === true) {
      const page = (move: TranscriptMove): void => {
        if (move === "top") {
          viewport.jump("start");
        } else if (move === "bottom") {
          viewport.jump("end");
        } else {
          viewport.scrollBy(move * Math.max(line, height - PAGE_OVERLAP * line));
        }
        moved();
      };
      transcriptPager.current = page;
      return () => {
        if (transcriptPager.current === page) {
          transcriptPager.current = undefined;
        } else {
          // another transcript took its place
        }
      };
    } else {
      return undefined; // a subagent's transcript beside the main one
    }
  });
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const y = contentOffset.y;
    // the page clamps its scroll to its height while the rows it shows are still measured: not the reader
    const clamped = y < placed.current && y >= contentSize.height - layoutMeasurement.height - 1;
    if (Math.abs(y - placed.current) < 1) {
      // where this view put it
    } else if (clamped) {
      // short of where this view put it until the rows are measured: put there again then
      placed.current = y;
    } else {
      // the reader's own scroll: the model takes it (at the end it follows the end again)
      placed.current = y;
      if (y >= contentSize.height - layoutMeasurement.height - 1) {
        viewport.jump("end"); // the page's end (its height in whole pixels): followed
      } else {
        viewport.scrollTo(y);
      }
      moved();
    }
  };
  // the search: its marks on the rows drawn, its current match's line in the middle once per change
  const opened = useMemo(() => new Set([...(open ?? []), ...(search?.opened ?? [])]), [open, search?.opened]);
  const colors = { line: theme.colors.customMessageBg, hit: theme.colors.accent };
  // the rows drawn change as the view moves: their marks after each frame
  useEffect(() => {
    const handle = requestAnimationFrame(() => paintSearch(frame.current, search, colors));
    return () => cancelAnimationFrame(handle);
  });
  // the current match in the middle, once per change: its row brought into the rows drawn first, then
  // its first occurrence's line (measured on the page) in the middle
  const centered = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const current = search?.current;
    if (search === undefined || current === undefined || centered.current === search.center) {
      // nothing to show, or shown
    } else if (viewport.startOf(current) === undefined && viewport.waiting) {
      // waiting for its row: the window comes there
    } else if (viewport.startOf(current) === undefined) {
      // outside the window: the view waits for its row (what it shows wants it), centered once it comes
      viewport.jump({ key: current, align: "center" });
      redraw();
    } else {
      const offset = matchOffset(frame.current, current, search);
      viewport.jump({ key: current, offset: offset ?? 0, align: "center" });
      centered.current = offset !== undefined ? search.center : undefined;
      redraw();
    }
  });
  // a document the help shows: from its first line
  const revealed = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (reveal === undefined || reveal.seq === revealed.current || viewport.startOf(reveal.key) === undefined) {
      // nothing to bring into sight, shown, or its row comes with the next rows
    } else {
      revealed.current = reveal.seq;
      viewport.jump({ key: reveal.key });
      redraw();
    }
  });
  // the view put back (a search left with Esc)
  const restored = useRef(restore ?? 0);
  useLayoutEffect(() => {
    if (restore === undefined || restore === restored.current) {
      // nothing put back
    } else {
      restored.current = restore;
      viewport.jump(anchor === undefined || anchor === "follow" ? "end" : { key: anchor.key, offset: anchor.offset });
      redraw();
    }
  }, [restore]);
  const range = viewport.range(Math.max(height, 10 * line));
  // until the window is ready (the store holds what it needs): one line, where the first row would be
  const ready = agent.windowReady;
  return (
    <View ref={frame} style={{ flex: 1 }}>
      <Scrollable
        ref={scroll}
        accessibilityLabel="transcript"
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 8 }}
        onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        {!ready ? <View style={{ height: ROW_GAP }} /> : null}
        {!ready ? (
          <T zone="chat" color="muted">
            loading...
          </T>
        ) : null}
        {ready ? <View style={{ height: range.before }} /> : null}
        {ready && range.from === 0 ? <View style={{ height: ROW_GAP }} /> : null}
        {(ready ? rows.slice(Math.max(0, range.from - 1), Math.max(0, range.to - 1)) : []).map((row) => (
          <Measured key={row.key} rowKey={row.key} onHeight={measured} nodes={nodes}>
            <MarkedRow
              row={row}
              expanded={expanded || opened.has(ownerOf(row))}
              current={search?.current === ownerOf(row)}
              matching={search?.matching.has(ownerOf(row)) === true}
              onChoose={(key) => onChooseMatch?.(key)}
              onDownload={onDownload}
            />
          </Measured>
        ))}
        {ready ? <View style={{ height: range.after }} /> : null}
      </Scrollable>
      {ready && !viewport.following && !viewport.atEnd ? (
        <View style={{ position: "absolute", right: 12, bottom: 8 }}>
          <Button
            label="Jump to latest"
            onPress={() => {
              viewport.jump("end");
              moved();
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
