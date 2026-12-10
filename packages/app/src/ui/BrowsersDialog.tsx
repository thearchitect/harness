// /browser in the editor's place, the TUI's twin (client/workbench/browsers-dialog.ts): a row per
// browser of the machine — its name a field (typing renames it; `default` keeps its name), open or
// closed — then `+ new`, and the share switch when the active session runs on another hub. The keys:
// ↑↓ move (the name typed applied), Enter opens (makes, switches), Ctrl+D removes (asked twice), Esc
// closes; a × removes by touch. A click opens a browser, the pointer selects a row.

import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import type { BrowsersDialog, BrowsersRow } from "#client/workbench/browsers-dialog.ts";
import { useTheme } from "../theme/theme.tsx";
import { LineField } from "./LineField.tsx";
import { T } from "./primitives.tsx";

/** The dialog's own keys in a browser, before the field takes them: ↑↓, Enter, Esc, Ctrl/Alt+D. */
function useDialogKeys(dialog: BrowsersDialog): void {
  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined; // a native build: touch alone
    } else {
      const down = (event: KeyboardEvent): void => {
        const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
        const removing = (event.ctrlKey || event.altKey) && !event.shiftKey && event.code === "KeyD";
        if (removing) {
          event.preventDefault();
          event.stopPropagation();
          void dialog.remove();
        } else if (plain && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          event.stopPropagation();
          dialog.keep();
          void dialog.move(event.key === "ArrowUp" ? -1 : 1);
        } else if (plain && event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          dialog.keep();
          void dialog.enter();
        } else if (plain && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dialog.close();
        } else {
          dialog.keep(); // the field's: typing, the cursor, deleting
        }
      };
      window.addEventListener("keydown", down, true);
      return () => window.removeEventListener("keydown", down, true);
    }
  }, [dialog]);
}

function label(row: BrowsersRow): string {
  switch (row.kind) {
    case "browser":
      return row.browser.name;
    case "new":
      return "+ new";
    case "share":
      return `share with ${row.hub}`;
    default:
      throw new Error(`unknown row: ${JSON.stringify(row satisfies never)}`);
  }
}

export function BrowsersDialogBlock({ dialog }: { dialog: BrowsersDialog }) {
  const theme = useTheme();
  const [hover, setHover] = useState<number | undefined>(undefined);
  useDialogKeys(dialog);
  const rows = dialog.rows();
  const said = dialog.line();
  return (
    <View accessibilityLabel="browsers" style={{ gap: 2 }}>
      {/* the title is on the dialogs' frame (EditorZone) */}
      {rows.map((row, index) => {
        const selected = index === dialog.selected;
        const editing = selected && dialog.editable();
        return (
          <Pressable
            key={row.kind === "browser" ? row.browser.id : row.kind}
            accessibilityRole="button"
            accessibilityLabel={`browser row ${label(row)}`}
            accessibilityState={{ selected }}
            onPress={() => {
              dialog.select(index);
              void dialog.enter();
            }}
            onHoverIn={() => {
              setHover(index);
              if (!selected) {
                dialog.select(index);
              } else {
                // selected already
              }
            }}
            onHoverOut={() => setHover(undefined)}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: selected || hover === index ? theme.colors.selectedBg : "transparent" }}
          >
            {editing ? (
              <View style={{ width: "40%" as never, maxWidth: "32ch" as never }}>
                <LineField label={row.kind === "new" ? "new browser's name" : `name of ${label(row)}`} value={dialog.draft} autoFocus onChange={(text) => dialog.type(text)} />
              </View>
            ) : (
              <T color={row.kind === "new" ? "muted" : selected ? "accent" : "text"} lines={1} style={{ width: "40%" as never, maxWidth: "32ch" as never }}>
                {label(row)}
              </T>
            )}
            {row.kind === "browser" ? <T color={row.browser.open ? "success" : "muted"}>{row.browser.open ? "open" : "closed"}</T> : null}
            {row.kind === "share" ? <T color={row.on ? "success" : "muted"}>{row.on ? "on" : "off"}</T> : null}
            {row.kind === "browser" && row.browser.id !== "default" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`remove ${row.browser.name}`}
                onPress={() => {
                  dialog.select(index);
                  void dialog.remove();
                }}
              >
                <T color="dim">×</T>
              </Pressable>
            ) : null}
          </Pressable>
        );
      })}
      {dialog.loading ? <T color="muted">reading the browsers…</T> : null}
      {said !== undefined ? <T color={said.level === "warning" ? "warning" : "muted"}>{said.text}</T> : null}
      <T color="dim">{dialog.hint()}</T>
    </View>
  );
}
