// A background task's screen in the app: its heading stays (name and state, its facts as label and
// value, the command whole however long, Stop while it runs), its output scrolls under it and
// follows its end. The words are the workbench's (task-view.ts), the same as the TUI's.

import * as Clipboard from "expo-clipboard";
import { useRef, type ComponentRef } from "react";
import { ScrollView, View } from "react-native";
import type { MainZone, Workbench } from "#client/workbench/workbench.ts";
import { useTheme } from "../theme/theme.tsx";
import { Button, T } from "./primitives.tsx";
import { Scrollable } from "./Scrollable";

/** The labels' column, in characters of the chat's font. */
const LABEL_CHARS = 14;

export function TaskView(props: { main: Extract<MainZone, { kind: "task" }>; workbench: Workbench }) {
  const { main, workbench } = props;
  const theme = useTheme();
  const heading = main.heading;
  const output = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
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
            <Button label="Stop" tone="error" disabled={!heading.running} onPress={() => void workbench.stopTask(main.taskId)} />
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
      <Scrollable
        ref={output}
        accessibilityLabel="task output"
        style={{ flex: 1, borderTopWidth: 1, borderColor: theme.colors.borderMuted }}
        contentContainerStyle={{ padding: 8 }}
        onScroll={(event) => {
          const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
          atEnd.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 4;
        }}
        scrollEventThrottle={50}
        onContentSizeChange={() => (atEnd.current ? output.current?.scrollToEnd({ animated: false }) : undefined)}
      >
        <T zone="chat" color="toolOutput" selectable>
          {main.output}
        </T>
      </Scrollable>
    </View>
  );
}
