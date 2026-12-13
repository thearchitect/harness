// /cfg:keys in the editor's place, the TUI's twin (client/workbench/keys-dialog.ts): a row per
// action, its description, then the commands under their heading (whose each is; one not in this
// session marked), their keys as chips — the default (struck while another action has its
// key), its own (a × removes one by touch), the slot. In a browser every keydown is the dialog's while
// it is drawn: Esc, ↑↓, ←→, Enter and Backspace alone are its own, any other key is set on the
// selected chip. A click or the pointer selects a chip. The native builds take no hardware keys
// yet: they show the keys, remove them by touch, and say where a key is set.

import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Pressable, View } from "react-native";
import { hintOf } from "#client/input/actions.ts";
import type { KeyChip, KeysDialog } from "#client/workbench/keys-dialog.ts";
import { listenDialogKeys, SETS_KEYS } from "../keyboard";
import { useTheme } from "../theme/theme.tsx";
import { T } from "./primitives.tsx";
import { Scrollable } from "./Scrollable";

function Chip({ chip, selected, onSelect, onRemove }: { chip: KeyChip; selected: boolean; onSelect: () => void; onRemove: (() => void) | undefined }) {
  const theme = useTheme();
  const [hover, setHover] = useState(false);
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  // the selected chip in sight in the rows' scroll (a browser's; a phone scrolls by touch)
  useEffect(() => {
    if (selected) {
      (ref.current as unknown as { scrollIntoView?: (options: { block: string }) => void } | null)?.scrollIntoView?.({ block: "nearest" });
    } else {
      // another chip is the selected one
    }
  }, [selected]);
  const struck = chip.kind === "default" && chip.takenBy !== undefined;
  const text = chip.kind === "slot" ? (selected ? (SETS_KEYS ? "press a key" : "a key is set from a keyboard: the TUI or a browser") : "+") : hintOf(chip.key);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={chip.kind === "slot" ? "add a key" : `${chip.kind === "default" ? "default" : "own"} key ${hintOf(chip.key)}${struck ? " (taken)" : ""}`}
      accessibilityState={{ selected }}
      onPress={onSelect}
      onHoverIn={() => {
        setHover(true);
        onSelect();
      }}
      onHoverOut={() => setHover(false)}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 2, paddingHorizontal: 4, backgroundColor: selected || hover ? theme.colors.selectedBg : "transparent" }}
    >
      <T color={selected ? "text" : struck || chip.kind === "slot" ? "dim" : "muted"} style={struck ? { textDecorationLine: "line-through" } : undefined}>
        {text}
      </T>
      {onRemove !== undefined ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`remove ${text}`} onPress={onRemove}>
          <T color="dim">×</T>
        </Pressable>
      ) : null}
    </Pressable>
  );
}

export function KeysDialogBlock({ dialog }: { dialog: KeysDialog }) {
  useEffect(
    () =>
      listenDialogKeys((key) => {
        if ("read" in key) {
          void dialog.press(key.read);
        } else {
          switch (key.own) {
            case "escape":
              dialog.close();
              break;
            case "up":
            case "down":
              dialog.move(key.own === "up" ? -1 : 1);
              break;
            case "left":
            case "right":
              dialog.moveChip(key.own === "left" ? -1 : 1);
              break;
            case "enter":
              dialog.toSlot();
              break;
            case "backspace":
              void dialog.remove();
              break;
            default:
              throw new Error(`unknown key: ${JSON.stringify(key.own satisfies never)}`);
          }
        }
      }),
    [dialog],
  );

  const rows = dialog.rows();
  const firstCommand = rows.findIndex((row) => row.kind === "command");
  const said = dialog.line();
  return (
    <View accessibilityLabel="keys" style={{ gap: 2 }}>
      {/* the title is on the dialogs' frame (EditorZone) */}
      <Scrollable style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 2 }}>
        {rows.map((row, index) => (
          <View key={row.target}>
            {index === firstCommand ? <T color="muted">commands</T> : null}
            <View accessibilityLabel={`${row.kind} ${row.label}`} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <T color={index === dialog.row ? "accent" : "text"} lines={1} style={{ width: "40%" as never, maxWidth: "32ch" as never }}>
                {row.label}
                {row.kind === "command" ? <T color="dim">{` ${row.present ? row.source : "not in this session"}`}</T> : null}
              </T>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, flex: 1 }}>
                {row.chips.map((chip, at) => (
                  <Chip
                    key={chip.kind === "slot" ? "slot" : `${chip.kind}:${chip.key}`}
                    chip={chip}
                    selected={index === dialog.row && at === dialog.chip}
                    onSelect={() => dialog.select(index, at)}
                    onRemove={
                      chip.kind === "own"
                        ? () => {
                            dialog.select(index, at);
                            void dialog.remove();
                          }
                        : undefined
                    }
                  />
                ))}
              </View>
            </View>
          </View>
        ))}
      </Scrollable>
      {dialog.commands === undefined ? <T color="muted">reading the session's commands…</T> : null}
      {said !== undefined ? <T color={said.level === "warning" ? "warning" : "muted"}>{said.text}</T> : null}
      <T color="dim">{dialog.hint()}</T>
    </View>
  );
}
