// A background task's screen in the app: its heading stays (name and state, its facts as label and
// value, the command whole however long, Stop while it runs), its output scrolls under it and
// follows its end (OutputList: the window of its lines, drawn virtually); nothing of the chat under it. The words are the workbench's (task-view.ts), the
// same as the TUI's; its keys too: ↑/↓ a line, PgUp/PgDn a page, Ctrl+Home/End its ends, Esc back to
// the session. A task in a terminal: its live screen in the output's place (TerminalView, the
// session's terminal's view), taken over by a click or Ctrl/Alt+/; its keys then its program's.

import * as Clipboard from "expo-clipboard";
import { useEffect, useRef } from "react";
import { Platform, View } from "react-native";
import type { MainZone, Workbench } from "#client/workbench/workbench.ts";
import { useTheme } from "../theme/theme.tsx";
import { Button, T } from "./primitives.tsx";
import { OutputList, type OutputMove } from "./OutputList.tsx";
import { TerminalView } from "./TerminalView.tsx";

/** The labels' column, in characters of the chat's font. */
const LABEL_CHARS = 14;

/** A line of the output, in pixels, for ↑/↓. */
const LINE = 20;

/** What a key does in the view: a scroll from where it is, an end, or back to the session. */
function keyOf(event: KeyboardEvent): { by: number } | { to: "start" | "end" } | "back" | undefined {
  const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
  const edge = (event.ctrlKey || event.altKey) && !event.metaKey && !event.shiftKey;
  if (plain && event.key === "ArrowUp") {
    return { by: -LINE };
  } else if (plain && event.key === "ArrowDown") {
    return { by: LINE };
  } else if (plain && event.key === "PageUp") {
    return { by: -0.9 };
  } else if (plain && event.key === "PageDown") {
    return { by: 0.9 };
  } else if (edge && event.key === "Home") {
    return { to: "start" };
  } else if (edge && event.key === "End") {
    return { to: "end" };
  } else if (plain && event.key === "Escape") {
    return "back";
  } else {
    return undefined; // global keys go on to the window; typing goes nowhere
  }
}

/** `keys`: the view holds the keyboard (nothing asks in the editor's place). */
export function TaskView(props: { main: Extract<MainZone, { kind: "task" }>; workbench: Workbench; keys: boolean }) {
  const { main, workbench, keys } = props;
  const theme = useTheme();
  const heading = main.heading;
  // where the view's keys move its output (OutputList's, while it shows)
  const pager = useRef<((move: OutputMove) => void) | undefined>(undefined);
  // whether the operator holds its terminal now, read at each key (stable: the listener is not made anew)
  const holdsTask = useRef(() => workbench.taskCaptured).current;

  // a browser's keys: the view's, before any other listener of the page
  useEffect(() => {
    const terminal = main.terminal;
    if (Platform.OS !== "web" || !keys || main.captured) {
      return undefined; // a phone scrolls by touch; a dialog over the view has the keys; a task taken over, its program
    } else {
      const key = (event: KeyboardEvent): void => {
        const does = keyOf(event);
        if (does === undefined) {
          // not the view's
        } else {
          event.preventDefault();
          event.stopPropagation();
          if (does === "back") {
            const tab = workbench.activeTab();
            if (tab !== undefined) {
              workbench.select(tab, "session");
            } else {
              // no session to go back to
            }
          } else if (terminal !== undefined) {
            // a task in a terminal: its history (up: back), a line or a screen at a time
            const rows = terminal.rows;
            const lines = "to" in does ? (does.to === "start" ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER) : Math.abs(does.by) < 1 ? Math.sign(-does.by) * (rows - 1) : Math.sign(-does.by);
            terminal.scroll(lines);
            workbench.client.changed();
          } else {
            // a command's lines: a page is a share of the view's height, a line its pixels
            pager.current?.(does);
          }
        }
      };
      globalThis.addEventListener("keydown", key, true);
      return () => globalThis.removeEventListener("keydown", key, true);
    }
  }, [keys, workbench, main.captured, main.terminal]);
  return (
    <View style={{ flex: 1 }}>
      {heading === undefined ? (
        <T color="dim">the task is gone</T>
      ) : (
        <View accessibilityLabel="task heading" style={{ padding: 8, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <T color={heading.running ? "accent" : heading.failed ? "error" : "success"}>{heading.running ? "●" : heading.failed ? "✗" : "✓"}</T>
            <T bold style={{ flex: 1 }}>
              {heading.title}
            </T>
            <T color={heading.running ? "accent" : heading.failed ? "error" : "muted"}>{heading.state}</T>
            {heading.stoppable ? <Button label="Stop" tone="error" onPress={() => void workbench.stopTask(main.taskId)} /> : null}
          </View>
          {heading.facts.map((fact) => (
            <View key={fact.label} style={{ flexDirection: "row", alignItems: "flex-start" }}>
              <T zone="chat" color="muted" style={{ width: `${LABEL_CHARS}ch` as never }}>
                {fact.label}
              </T>
              <T zone="chat" selectable style={{ flex: 1, minWidth: 0 }}>
                {fact.value}
              </T>
              {fact.copy === true ? <Button label="copy" onPress={() => void Clipboard.setStringAsync(fact.value)} /> : null}
            </View>
          ))}
          <T color="dim">{heading.hint}</T>
        </View>
      )}
      {main.terminal !== undefined ? (
        <View style={{ flex: 1, borderTopWidth: 1, borderColor: theme.colors.borderMuted }}>
          <TerminalView
            terminal={main.terminal}
            client={workbench.client}
            onHide={() => workbench.takeTask(false)}
            task={{ title: main.task?.name !== undefined ? `${main.taskId} · ${main.task.name}` : main.taskId, captured: main.captured, holds: holdsTask, onTake: () => workbench.takeTask(true) }}
          />
        </View>
      ) : (
        <OutputList output={main.output} onSight={(key, sight) => workbench.seeOutput(key, sight)} pager={pager} />
      )}
    </View>
  );
}
