// The transcript in the chat zone: user messages, answers (thinking, Markdown, tool rows with their
// results), the operator's commands, extensions' messages, harness's mode chips and finish banners,
// summaries; the answer in flight at the end. A virtualized list: older entries load at the top, the
// view follows new ones until the user scrolls up, then "Jump to latest" brings it back.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import * as Clipboard from "expo-clipboard";
import { FlatList, Platform, Pressable, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { gapText, type AgentModel, type Message, type ToolRun, type TranscriptItem } from "#client/model/agent-model.ts";
import type { ScrollAnchor } from "#client/workbench/view-state.ts";
import type { SearchView } from "#client/workbench/workbench.ts";
import { columnWidths, TABLE_NARROW, TABLE_SHARE } from "#client/model/tables.ts";
import { centerMatch, paintSearch } from "./search-marks";
import { CLOCK_TICK_MS, formatDuration } from "#client/spinner.ts";
import { MODE_TEXT, isRunMode } from "#protocol/modes.ts";
import type { Lane } from "#protocol/state.ts";
import { charWidth, lineHeight, useTheme, type Token } from "../theme/theme.tsx";
import { onReaderScroll } from "./web-events";

/** Lines of the page before kept in sight when PgUp/PgDn turn it (the TUI's too). */
const PAGE_OVERLAP = 4;

/** The main transcript's page turner, while one shows (App's PgUp/PgDn). */
export const transcriptPager: { current: ((move: TranscriptMove) => void) | undefined } = { current: undefined };

/** A page up (-1) or down (1), the beginning or the end. */
export type TranscriptMove = -1 | 1 | "top" | "bottom";
import { Markdown } from "./Markdown.tsx";
import { displayDetailsOf, DisplayView, DocumentBlock, ZoomableImage } from "./DisplayView.tsx";
import { Button, T } from "./primitives.tsx";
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

/** The most telling argument of a tool call, for its row's title (task_start's: its command, or its subagent's `@name`). */
export function argumentSummary(args: unknown): string {
  const record = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  const command = typeof record.command === "object" && record.command !== null ? (record.command as { command?: unknown }).command : record.command;
  const subagent = typeof record.subagent === "object" && record.subagent !== null ? `@${String((record.subagent as { name?: unknown }).name ?? "")}` : undefined;
  const first = record.path ?? command ?? subagent ?? record.pattern ?? record.query ?? record.url ?? record.file ?? record.code ?? record.description;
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
function rowsOf(agent: AgentModel, known: Map<string, Row>): Row[] {
  const results = new Map<string, Message>();
  for (const item of agent.items) {
    if (item.kind === "message" && item.message.role === "toolResult") {
      results.set(String(item.message.toolCallId), item.message);
    } else {
      // not a result
    }
  }
  const rows: Row[] = [];
  const same = (row: Row): Row => {
    const old = known.get(row.key);
    const kept =
      old !== undefined &&
      ((old.kind === "item" && row.kind === "item" && old.item === row.item) ||
        (old.kind === "tool" && row.kind === "tool" && old.call === row.call && old.result === row.result && old.live === row.live && row.live === undefined));
    const result = kept ? old : row;
    known.set(row.key, result);
    return result;
  };
  for (const item of agent.items) {
    if (!drawn(item)) {
      continue; // tool results are drawn in their call's row; other entries are not drawn
    } else if (item.kind === "message" && item.message.role === "assistant") {
      rows.push(same({ kind: "item", key: item.key, item }));
      for (const call of blocksOf(item.message.content).filter((block) => block.type === "toolCall")) {
        rows.push(same({ kind: "tool", key: `${item.key}:${call.id}`, owner: item.key, call, result: results.get(String(call.id)), live: agent.tools.get(String(call.id)), ...(item.lane !== undefined ? { lane: item.lane } : {}) }));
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
      return <Assistant message={row.message} />;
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
  return (
    <View style={{ backgroundColor: theme.colors[background], paddingHorizontal: 8, paddingVertical: 3 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${call.name ?? "tool"} ${argumentSummary(call.arguments)}`} accessibilityState={{ expanded: shown }} onPress={() => setOpen(!shown)}>
        <T zone="chat" color="toolTitle" lines={shown ? undefined : 1}>
          <T zone="chat" bold>
            {call.name}
          </T>{" "}
          {argumentSummary(call.arguments)}
        </T>
      </Pressable>
      {editsOf(call) !== undefined ? (
        <DiffView edits={editsOf(call) ?? []} />
      ) : shown ? (
        <T zone="chat" color="dim" selectable>
          {JSON.stringify(call.arguments, null, 2)}
        </T>
      ) : null}
      {shownFile !== undefined ? (
        <DisplayView details={shownFile} />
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

/** Removed and added lines: one column, or side by side when the window is wide. */
function DiffView({ edits }: { edits: Edit[] }) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const sideBySide = width >= 1200;
  const lines = (text: string, prefix: string): string[] => (text === "" ? [] : text.split("\n").map((line) => `${prefix} ${line}`));
  return (
    <View accessibilityLabel="diff" style={{ gap: 4, paddingVertical: 2 }}>
      {edits.map((edit, index) => {
        const removed = lines(edit.oldText, "-").slice(0, DIFF_LINES);
        const added = lines(edit.newText, "+").slice(0, DIFF_LINES);
        return sideBySide && removed.length > 0 ? (
          <View key={index} style={{ flexDirection: "row", gap: 8 }}>
            <T zone="chat" color="toolDiffRemoved" selectable style={{ flex: 1 }}>
              {removed.join("\n")}
            </T>
            <T zone="chat" color="toolDiffAdded" selectable style={{ flex: 1, borderLeftWidth: 1, borderColor: theme.colors.borderMuted, paddingLeft: 8 }}>
              {added.join("\n")}
            </T>
          </View>
        ) : (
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

function Assistant({ message }: { message: Message }) {
  const blocks = blocksOf(message.content);
  return (
    <View style={{ gap: 4 }}>
      {blocks.map((block, index) =>
        block.type === "thinking" && (block.thinking ?? "") !== "" ? (
          <T key={index} zone="chat" color="thinkingText" italic selectable>
            {block.thinking}
          </T>
        ) : block.type === "text" && (block.text ?? "") !== "" ? (
          <Markdown key={index} source={block.text ?? ""} />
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
          return <Assistant message={message} />;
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
        case "custom":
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
      // entries not loaded yet (transcript-source.ts reads them)
      return (
        <T zone="chat" color="dim">
          {gapText(item)}
        </T>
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
  if (type === "harness-finished" && isRunMode(record.mode)) {
    const seconds = typeof record.durationMs === "number" ? (record.durationMs / 1000).toFixed(1) : "?";
    const cost = typeof record.costUsd === "number" ? record.costUsd.toFixed(3) : "0.000";
    return (
      <T zone="chat" color={record.interrupted === true ? "warning" : "dim"}>
        {`${record.interrupted === true ? MODE_TEXT[record.mode].interrupted : MODE_TEXT[record.mode].finished}  ${String(record.model ?? "")} • ${String(record.effort ?? "")} / ${seconds}s / $${cost}`}
      </T>
    );
  } else {
    return null;
  }
}

/**
 * A session's transcript. `anchor` is where its tab left it (the end it followed, or the entry at
 * its top): it comes back when the transcript is shown, older entries loading until that entry is
 * there; `onAnchor` hears where it is as the operator scrolls.
 */
export function Transcript({
  agent,
  expanded,
  anchor,
  onAnchor,
  onLoadOlder,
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
  onLoadOlder: () => void;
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
  const list = useRef<FlatList<Row>>(null);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const [following, setFollowingState] = useState(anchor === undefined || anchor === "follow");
  // what the list's events decide by: the reader's last choice at once, not at the next render (a
  // content size change right after a PgUp would take the list back to its end)
  const followingNow = useRef(following);
  /**
   * Whether the reader has scrolled since the list last followed its end: only the reader's own
   * scroll leaves the end; one the layout makes (a resize, rows measured) is taken back to it.
   */
  const reader = useRef(false);
  const setFollowing = (value: boolean): void => {
    followingNow.current = value;
    // following again (at the end, Jump to latest, the view put back): the reader's scroll is over
    reader.current = reader.current && !value;
    setFollowingState(value);
  };
  useEffect(() => onReaderScroll((list.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.(), () => (reader.current = true)), []);
  const known = useRef(new Map<string, Row>());
  const settled = useMemo(() => rowsOf(agent, known.current), [agent, agent.items, agent.tools.size, agent.running]);
  // the message being written, and its calls with their arguments so far
  // the foreground subagent's while its caller waits in the call, in its lane
  const live = agent.streaming !== undefined ? { message: agent.streaming, lane: undefined } : agent.laneStreaming;
  const rows = useMemo<Row[]>(
    () =>
      live !== undefined
        ? [
            ...settled,
            { kind: "streaming", key: "streaming", message: live.message, ...(live.lane !== undefined ? { lane: live.lane } : {}) },
            ...blocksOf(live.message.content)
              .filter((block) => block.type === "toolCall")
              .map((call): Row => ({ kind: "tool", key: `streaming:${String(call.id)}`, owner: "streaming", call, result: undefined, live: agent.tools.get(String(call.id)), ...(live.lane !== undefined ? { lane: live.lane } : {}) })),
          ]
        : settled,
    [settled, agent.streaming, agent.laneStreaming],
  );
  const top = useRef<string | undefined>(undefined);
  const restoring = useRef(anchor !== undefined && anchor !== "follow" ? anchor.key : undefined);
  const onViewable = useRef(({ viewableItems }: { viewableItems: { key: string }[] }) => {
    top.current = viewableItems[0]?.key;
  });
  // PgUp/PgDn (the chat's transcript.pageUp/pageDown): the window's transcript turns a page;
  // Ctrl+Home/End (transcript.top/bottom): to its beginning (its older entries loaded by the app
  // first), to its end following it again
  const scrolled = useRef({ offset: 0, height: 0 });
  // registered in the commit that draws the transcript: a PgUp pressed as it appears turns its page
  useLayoutEffect(() => {
    if (primary === true) {
      const page = (move: TranscriptMove): void => {
        // the reader's own scroll: the list stops going to its end (back at it, its scroll follows again)
        reader.current = true;
        if (move === "top") {
          setFollowing(false);
          list.current?.scrollToOffset({ offset: 0, animated: false });
        } else if (move === "bottom") {
          setFollowing(true);
          list.current?.scrollToEnd({ animated: false });
        } else {
          // where the list is now (a page's scroll node), else as its last scroll event told
          const node = (list.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.() as { scrollTop?: unknown; clientHeight?: unknown } | undefined;
          const offset = typeof node?.scrollTop === "number" ? node.scrollTop : scrolled.current.offset;
          const height = typeof node?.clientHeight === "number" ? node.clientHeight : scrolled.current.height;
          const overlap = PAGE_OVERLAP * lineHeight(theme.chat);
          const step = Math.max(lineHeight(theme.chat), height - overlap);
          if (move === -1) {
            setFollowing(false);
          } else {
            // a page down: the scroll tells whether it reached the end
          }
          list.current?.scrollToOffset({ offset: Math.max(0, offset + move * step), animated: false });
        }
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
  }, [primary, theme.chat]);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    scrolled.current = { offset: contentOffset.y, height: layoutMeasurement.height };
    const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24;
    if (atEnd) {
      setFollowing(true);
    } else if (followingNow.current && !reader.current) {
      // the layout moved the list short of its end (rows measured, the window resized): back to it
      list.current?.scrollToEnd({ animated: false });
      return;
    } else {
      setFollowing(false);
    }
    if (restoring.current === undefined) {
      onAnchor?.(atEnd || top.current === undefined ? "follow" : { key: top.current, offset: 0 });
    } else {
      // the tab's own place is coming back
    }
  };
  // the tab's place: its entry at the top once the entry is loaded
  useEffect(() => {
    const key = restoring.current;
    if (key === undefined) {
      return; // following the end
    } else {
      const index = rows.findIndex((row) => row.key === key);
      if (index >= 0) {
        restoring.current = undefined;
        setTimeout(() => list.current?.scrollToIndex({ index, animated: false, viewPosition: 0 }), 0);
      } else if (!agent.complete) {
        onLoadOlder(); // not loaded yet: its source reads on
      } else {
        restoring.current = undefined; // the entry is gone
      }
    }
  }, [rows]);
  // the search: its marks on the rows drawn, its current match's line in the middle once per change
  const opened = useMemo(() => new Set([...(open ?? []), ...(search?.opened ?? [])]), [open, search?.opened]);
  const colors = { line: theme.colors.customMessageBg, hit: theme.colors.accent };
  const repaint = (): void => paintSearch(frame.current, search, colors);
  useEffect(() => {
    const handle = requestAnimationFrame(repaint);
    return () => cancelAnimationFrame(handle);
  }, [rows, search, theme]);
  const centered = useRef<number | undefined>(undefined);
  useEffect(() => {
    const current = search?.current;
    if (search === undefined || current === undefined || centered.current === search.center) {
      return; // nothing to show, or shown
    } else {
      const index = rows.findIndex((row) => ownerOf(row) === current);
      if (index >= 0) {
        centered.current = search.center;
        // not following while the match is brought into sight (the end would take the view back)
        setFollowing(false);
        list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
        // the row drawn (opened): its first occurrence in the middle; then the view follows if it is at
        // the end (a list that fits shows its end: no scroll event comes to say so)
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const node = (list.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.();
          centerMatch(node, frame.current, current, search);
          repaint();
          const view = node as { scrollTop?: unknown; clientHeight?: unknown; scrollHeight?: unknown } | undefined;
          if (typeof view?.scrollTop === "number" && typeof view.clientHeight === "number" && typeof view.scrollHeight === "number") {
            setFollowing(view.scrollTop + view.clientHeight >= view.scrollHeight - 24);
          } else {
            // no DOM list (the app): its scroll events tell
          }
        }));
      } else {
        // not loaded yet: the rows come
      }
    }
  }, [search, rows]);
  // a document the help shows: from its first line
  const revealed = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (reveal === undefined || reveal.seq === revealed.current) {
      return; // nothing to bring into sight
    } else {
      const index = rows.findIndex((row) => row.key === reveal.key);
      if (index >= 0) {
        revealed.current = reveal.seq;
        setFollowing(false);
        reader.current = true;
        setTimeout(() => list.current?.scrollToIndex({ index, animated: false, viewPosition: 0 }), 0);
      } else {
        // its row comes with the next rows
      }
    }
  }, [reveal, rows]);
  // the view put back (a search left with Esc)
  const restored = useRef(restore ?? 0);
  useEffect(() => {
    if (restore === undefined || restore === restored.current) {
      return; // nothing put back
    } else {
      restored.current = restore;
      if (anchor === undefined || anchor === "follow") {
        setFollowing(true);
        list.current?.scrollToEnd({ animated: false });
      } else {
        restoring.current = anchor.key;
        const index = rows.findIndex((row) => row.key === anchor.key);
        if (index >= 0) {
          restoring.current = undefined;
          list.current?.scrollToIndex({ index, animated: false, viewPosition: 0 });
        } else {
          // its entry is loading: the restoring effect takes it
        }
      }
    }
  }, [restore]);
  return (
    <View ref={frame} style={{ flex: 1 }}>
      <FlatList
        ref={list}
        accessibilityLabel="transcript"
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={search}
        renderItem={({ item: row }) => (
          <MarkedRow
            row={row}
            expanded={expanded || opened.has(ownerOf(row))}
            current={search?.current === ownerOf(row)}
            matching={search?.matching.has(ownerOf(row)) === true}
            onChoose={(key) => onChooseMatch?.(key)}
            onDownload={onDownload}
          />
        )}
        contentContainerStyle={{ gap: 8, padding: 8 }}
        onScroll={onScroll}
        onScrollBeginDrag={() => (reader.current = true)}
        scrollEventThrottle={64}
        onViewableItemsChanged={onViewable.current}
        onMomentumScrollEnd={repaint}
        onScrollToIndexFailed={({ index }) => setTimeout(() => list.current?.scrollToIndex({ index, animated: false, viewPosition: 0 }), 50)}
        onContentSizeChange={() => {
          if (followingNow.current) {
            list.current?.scrollToEnd({ animated: false });
          } else {
            // the reader is elsewhere
          }
        }}
        onStartReached={agent.items.find((item) => item.kind !== "local" && item.kind !== "document")?.kind === "gap" ? onLoadOlder : undefined}
        onStartReachedThreshold={2}
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
      />
      {!following ? (
        <View style={{ position: "absolute", right: 12, bottom: 8 }}>
          <Button
            label="Jump to latest"
            onPress={() => {
              setFollowing(true);
              list.current?.scrollToEnd({ animated: false });
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
