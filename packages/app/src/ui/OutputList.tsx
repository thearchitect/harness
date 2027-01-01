// A task's output in the app: the rows its window holds (client/workbench/output-window.ts) between
// the room of the lines it does not, drawn virtually by the client's model of where it is seen
// (transcript-viewport.ts) as the transcript is — the rows it names drawn, their heights told to it as
// the page measures them, the page's scroll put where it says; what is in sight told after each
// frame, in the lines' numbers, so the window reads around it. A line is two columns: its time stamp,
// dim, and its text, which wraps in its own column; a line the program wrote to stderr in the theme's
// `error`; a file's lines after a `→ <path>` row. The room of the lines not held is scaled down when
// the whole would be taller than a page can scroll (MAX_HEIGHT).

import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Platform, ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { sameSight, TranscriptViewport, type Sight, type ViewportRow } from "#client/model/transcript-viewport.ts";
import type { OutputRow, TaskOutput } from "#client/workbench/output-window.ts";
import { lineHeight, useTheme } from "../theme/theme.tsx";
import { T } from "./primitives.tsx";
import { Scrollable } from "./Scrollable";
import { layoutHeight, ownScrolling } from "./web-events";

/** The tallest the output's page is made, in pixels: browsers scroll no further (Firefox's limit is about 17.9 million). */
export const MAX_HEIGHT = 8_000_000;

/** A move of the view by the keys: by pixels (a share of the view's height below 1: a page), or to an end. */
export type OutputMove = { by: number } | { to: "start" | "end" };

/** The heights the rows are taken to have: a line's one line of text; a gap's its lines', scaled to keep the whole within MAX_HEIGHT. */
function placedRows(rows: readonly OutputRow[], line: number): ViewportRow[] {
  const held = rows.filter((row) => row.kind !== "gap").length * line;
  const gaps = rows.reduce((sum, row) => sum + (row.kind === "gap" ? row.lines * line : 0), 0);
  const scale = held + gaps > MAX_HEIGHT && gaps > 0 ? Math.max(0, MAX_HEIGHT - held) / gaps : 1;
  return rows.map((row) => (row.kind === "gap" ? { key: row.key, estimate: Math.max(line, Math.round(row.lines * line * scale)), span: { from: row.from, to: row.to } } : { key: row.key, estimate: line, at: row.at }));
}

/** A row drawn, its height told as the page lays it out (onLayout), its node kept where the page can measure it in the frame. */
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
    >
      {children}
    </View>
  );
}

/** A line, or a file's row: its stamp's column, its text's beside it. */
function Line({ row }: { row: Exclude<OutputRow, { kind: "gap" }> }) {
  const text = row.kind === "path" ? `→ ${row.path}` : row.text;
  const color = row.kind === "line" && row.channel === "stderr" ? "error" : "toolOutput";
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
      <T zone="chat" color="dim" selectable>
        {`${row.stamp} `}
      </T>
      <T zone="chat" color={color} selectable style={{ flex: 1, minWidth: 0, ...(Platform.OS === "web" ? { wordBreak: "break-word" } : {}) } as never}>
        {text === "" ? " " : text}
      </T>
    </View>
  );
}

/** `pager`: where the view's keys move it (TaskView's keys, while the view has them). */
export function OutputList({ output, onSight, pager }: { output: TaskOutput; onSight: (key: string, sight: Sight) => void; pager: { current: ((move: OutputMove) => void) | undefined } }) {
  const theme = useTheme();
  const line = lineHeight(theme.chat);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // where the output is seen, one model a task's (another task's starts at its end)
  const viewport = useMemo(() => new TranscriptViewport(), [output.key]);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [height, setHeight] = useState(0);
  /** Where this view last put the page's scroll: a scroll event elsewhere is the reader's. */
  const placed = useRef(0);
  const rowsSet = useRef<{ view: TranscriptViewport; rows: readonly OutputRow[]; line: number; gaps: Map<string, number> } | undefined>(undefined);
  if (rowsSet.current?.view !== viewport || rowsSet.current.rows !== output.rows || rowsSet.current.line !== line) {
    const rows = placedRows(output.rows, line);
    viewport.setRows(rows);
    // the heights of the lines left behind let go: what is kept does not grow with what was read
    viewport.forgetOthers();
    rowsSet.current = { view: viewport, rows: output.rows, line, gaps: new Map(rows.filter((row) => row.span !== undefined).map((row) => [row.key, row.estimate])) };
  } else {
    // the same rows
  }
  const gaps = rowsSet.current?.gaps ?? new Map<string, number>();
  viewport.resize(height);
  const place = (): void => {
    const top = viewport.top;
    if (Math.abs(top - placed.current) >= 1) {
      placed.current = top;
      scroll.current?.scrollTo({ y: top, animated: false });
    } else {
      // there already
    }
  };
  useLayoutEffect(place);
  useEffect(() => ownScrolling((scroll.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.()), []);
  // what the view shows, after each frame that changed it: its window reads around it
  const told = useRef<{ key: string; sight: Sight } | undefined>(undefined);
  useLayoutEffect(() => {
    const sight = viewport.sight;
    if (told.current?.key === output.key && sameSight(told.current.sight, sight)) {
      // told already
    } else if (output.loading || output.error !== undefined) {
      // nothing in sight yet
    } else {
      told.current = { key: output.key, sight };
      onSight(output.key, sight);
    }
  });
  const measured = (key: string, rowHeight: number): void => {
    if (viewport.setHeight(key, rowHeight)) {
      place();
      redraw();
    } else {
      // the height it had
    }
  };
  // the rows drawn measured in the frame that lays them out, where the page can
  const nodes = useRef(new Map<string, unknown>()).current;
  useLayoutEffect(() => {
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
  // the view's keys: a line, a page, its ends
  useLayoutEffect(() => {
    const move = (to: OutputMove): void => {
      if ("to" in to) {
        viewport.jump(to.to);
      } else {
        viewport.scrollBy(Math.abs(to.by) < 1 ? to.by * height : to.by);
      }
      redraw();
    };
    pager.current = move;
    return () => {
      if (pager.current === move) {
        pager.current = undefined;
      } else {
        // another view took its place
      }
    };
  });
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const y = contentOffset.y;
    // the page clamps its scroll to its height while the rows it shows are still measured: not the reader
    const clamped = y < placed.current && y >= contentSize.height - layoutMeasurement.height - 1;
    if (Math.abs(y - placed.current) < 1) {
      // where this view put it
    } else if (clamped) {
      placed.current = y;
    } else {
      placed.current = y;
      if (y >= contentSize.height - layoutMeasurement.height - 1) {
        viewport.jump("end"); // the page's end: followed
      } else {
        viewport.scrollTo(y);
      }
      redraw();
    }
  };
  const range = viewport.range(Math.max(height, 10 * line));
  return (
    <Scrollable
      ref={scroll}
      accessibilityLabel="task output"
      style={{ flex: 1, borderTopWidth: 1, borderColor: theme.colors.borderMuted }}
      contentContainerStyle={{ paddingHorizontal: 8 }}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      onScroll={onScroll}
      scrollEventThrottle={16}
    >
      {output.error !== undefined ? (
        <T zone="chat" color="error" selectable>
          {output.error}
        </T>
      ) : output.loading ? (
        <T zone="chat" color="muted">
          loading...
        </T>
      ) : (
        <>
          <View style={{ height: range.before }} />
          {output.rows.slice(range.from, range.to).map((row) =>
            row.kind === "gap" ? (
              <View key={row.key} style={{ height: gaps.get(row.key) ?? 0 }} />
            ) : (
              <Measured key={row.key} rowKey={row.key} onHeight={measured} nodes={nodes}>
                <Line row={row} />
              </Measured>
            ),
          )}
          <View style={{ height: range.after }} />
        </>
      )}
    </Scrollable>
  );
}
