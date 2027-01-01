// The session's terminal over the main area, the TUI's twin (plan polish-3 F): a frame in the accent
// border color, the title naming the directory and the key that hides it (Ctrl/Alt+/), the hub's shell
// as the client's terminal model draws it (ANSI lines in the chrome zone's monospace font). Its size
// in cells follows the frame. While it is shown every key is the shell's (keyboard.web.ts) but the
// way out (Ctrl/Alt+/); pasted text arrives bracketed when the program asks for
// it. On a phone a strip of keys (↑ ↓ ⏎ Esc Tab Ctrl+C) and a field for typing stand under it.
//
// A task in a terminal (`task`) is drawn by the same view in the task's view: its size is the task's
// (no resize from the layout), its frame in the border colour until the operator takes it over (a
// click, or Ctrl/Alt+/), then in the accent colour, its keys and clicks the program's (the clicks in
// the mouse encoding it asked for: terminal/src/mouse.ts) but the way out.

import { useEffect, useLayoutEffect, useReducer, useState } from "react";
import { Platform, Text, TextInput, View, type LayoutChangeEvent } from "react-native";
import { parseAnsiLine } from "#client/ansi.ts";
import type { TerminalModel } from "#client/model/terminal-model.ts";
import type { ClientModel } from "#client/model/client-model.ts";
import { charWidth, fontOf, lineHeight, useTheme } from "../theme/theme.tsx";
import { listenComponentKeys } from "../keyboard";
import { keymapOf } from "#client/input/policy.ts";
import { cellAt } from "#terminal/mouse.ts";
import { spanStyle } from "./ComponentView.tsx";
import { Button, T } from "./primitives.tsx";

/** Under the frame on a phone, as in ComponentView. */
const PHONE_KEYS: [string, string][] = [
  ["↑", "\x1b[A"],
  ["↓", "\x1b[B"],
  ["⏎", "\r"],
  ["esc", "\x1b"],
  ["tab", "\t"],
  ["ctrl+c", "\x03"],
];

/**
 * A task in a terminal: its name in the title, whether the operator took it over (as drawn; `holds`:
 * now, read at each key), how they take it.
 */
export type TaskTerminal = { title: string; captured: boolean; holds: () => boolean; onTake: () => void };

export function TerminalView({ terminal, client, onHide, task }: { terminal: TerminalModel; client: ClientModel; onHide: () => void; task?: TaskTerminal }) {
  const theme = useTheme();
  const zone = theme.chrome;
  const cell = { width: charWidth(zone), height: lineHeight(zone) };
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [size, setSize] = useState<{ cols: number; rows: number } | undefined>(undefined);
  useEffect(() => client.onChange(redraw), [client]);
  // the keys are the program's from the moment it shows (before the paint: no key slips past it), a task's while taken over (from the moment it is, until the moment it is given back); Enter after a shell exited starts another
  const holds = task?.holds;
  useLayoutEffect(
    () =>
      listenComponentKeys(
        (bytes) => (terminal.state === "exited" && bytes === "\r" && holds === undefined ? void terminal.open(terminal.cols, terminal.rows) : terminal.input(bytes)),
        terminal.program.kind === "prompt" ? "prompt" : "terminal",
        () => keymapOf(client.ui.values),
        () => terminal.bracketedPaste,
        () => terminal.keyModes,
        holds ?? (() => true),
      ),
    [terminal, holds],
  );
  useEffect(() => {
    if (terminal.fixed) {
      // a task's: its own size, opened as it is
      if (terminal.state === "closed") {
        void terminal.open(terminal.cols, terminal.rows);
      } else {
        // open
      }
    } else if (size === undefined) {
      return; // not measured yet
    } else if (terminal.state === "closed") {
      void terminal.open(size.cols, size.rows);
    } else {
      terminal.resize(size.cols, size.rows);
    }
  }, [terminal, size?.cols, size?.rows]);
  const onLayout = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout;
    const next = { cols: Math.max(20, Math.floor((width - 4) / cell.width)), rows: Math.max(4, Math.floor(height / cell.height)) };
    if (next.cols !== size?.cols || next.rows !== size.rows) {
      setSize(next);
    } else {
      // the same size
    }
  };

  const view = terminal.view();
  const key = (bytes: string) => () => terminal.input(bytes);
  const toggle = keymapOf(client.ui.values).hint("terminal.toggle");
  const accent = task === undefined || task.captured;
  const title =
    task !== undefined
      ? ` ${task.title} · ${terminal.cols}×${terminal.rows} · ${toggle} ${task.captured ? "gives it back" : "takes it over"} `
      : terminal.program.kind === "prompt"
        ? " message · the editor's exit puts it back "
        : ` terminal · ${terminal.cwd} · ${Platform.OS === "web" ? `${toggle} hide` : "terminal hides"} `;
  // a click on a task's screen: it takes it over, then its cells are the program's (as it asked for the mouse)
  const press = (event: { nativeEvent: { locationX: number; locationY: number } }): void => {
    if (task === undefined) {
      // a session's terminal takes no clicks
    } else if (!task.captured) {
      task.onTake();
    } else {
      // the cell under the pointer (the screen's padding of 2 before its first column); the program asked for no clicks: nothing
      const at = cellAt({ x: event.nativeEvent.locationX, y: event.nativeEvent.locationY }, cell, { x: 2, y: 0 });
      terminal.pointer({ kind: "click", ...at });
    }
  };
  return (
    <View accessibilityLabel={task !== undefined ? "task terminal" : "terminal"} style={{ flex: 1, borderWidth: 1, borderColor: accent ? theme.colors.borderAccent : theme.colors.border, backgroundColor: theme.colors.pageBg }}>
      <T color={accent ? "borderAccent" : "border"} lines={1}>
        {title}
      </T>
      <View onLayout={onLayout} onStartShouldSetResponder={() => task !== undefined} onResponderRelease={press} style={{ flex: 1, paddingHorizontal: 2, overflow: "hidden" }}>
        {view.lines.map((raw, index) => {
          const line = parseAnsiLine(raw);
          const cursor = view.cursor?.y === index ? view.cursor.x : undefined;
          return (
            <Text key={index} style={[fontOf(zone), { color: theme.colors.text }]} numberOfLines={1}>
              {line.spans.map((span, spanIndex) => (
                <Text key={spanIndex} style={spanStyle(span.style, theme.colors)}>
                  {span.text}
                </Text>
              ))}
              {cursor !== undefined ? <Text style={{ position: "absolute", left: cursor * cell.width, width: cell.width, backgroundColor: theme.colors.accent, opacity: 0.6 }}> </Text> : null}
            </Text>
          );
        })}
        {terminal.state === "exited" ? <T color="warning">{task !== undefined ? `[exited ${terminal.exitCode ?? "?"}]` : `[exited ${terminal.exitCode ?? "?"}] · enter restarts`}</T> : null}
      </View>
      {Platform.OS !== "web" && (task === undefined || task.captured) ? (
        <View style={{ flexDirection: "row", gap: 4, flexWrap: "wrap", alignItems: "center", padding: 4 }}>
          <Button label={task !== undefined ? "give back" : "hide"} onPress={onHide} />
          {PHONE_KEYS.map(([label, bytes]) => (
            <Button key={label} label={label} onPress={terminal.state === "exited" && bytes === "\r" ? () => void terminal.open(terminal.cols, terminal.rows) : key(bytes)} />
          ))}
          <TextInput
            accessibilityLabel="type to the terminal"
            placeholder="type"
            placeholderTextColor={theme.colors.dim}
            value=""
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(text) => (text !== "" ? terminal.input(text) : undefined)}
            onKeyPress={(event) => (event.nativeEvent.key === "Backspace" ? terminal.input("\x7f") : undefined)}
            onSubmitEditing={key("\r")}
            style={[fontOf(zone), { flex: 1, minWidth: 80, color: theme.colors.text, borderBottomWidth: 1, borderColor: theme.colors.borderMuted }]}
          />
        </View>
      ) : null}
    </View>
  );
}
