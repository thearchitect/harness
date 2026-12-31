// The app's single-line input, the TUI's LineField's twin (plan polish-3 B): one line, no padding,
// the platform's own cursor and arrows. While it has the focus, a value from outside (another client)
// does not overwrite what is typed. In a list it is a row: ↑/↓ leave it for the rows around it
// (web-events: data-list-row).

import { useEffect, useRef, useState, type ComponentRef } from "react";
import { TextInput } from "react-native";
import { fontOf, useTheme } from "../theme/theme.tsx";
import { keepScrollOff } from "./web-events";

/** A text's characters as the operator sees them (graphemes). */
function characters(text: string): number {
  return [...new Intl.Segmenter().segment(text)].length;
}

export function LineField(props: {
  label: string;
  value: string;
  placeholder?: string;
  /** Drawn as bullets (secrets). */
  secure?: boolean;
  autoFocus?: boolean;
  /** What is typed applies with Enter alone: left without it, the field shows its value again. */
  appliesOnEnter?: boolean;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  onBlur?: () => void;
  onEscape?: () => void;
  /** ↑ and ↓ in the field (a search steps between its matches); the cursor keeps them otherwise. */
  onArrow?: (direction: "up" | "down") => void;
  /** Characters kept on either side of the cursor while the text goes on (`ui.scrollOff.horizontal`). */
  scrollOff?: number;
  /** The most characters the text may have: what would make it longer is not typed (a paste is refused whole). */
  maxChars?: number;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState(props.value);
  const focused = useRef(false);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (!focused.current) {
      setDraft(props.value);
    } else {
      // typing here: the field's own text stands
    }
  }, [props.value]);

  return (
    <TextInput
      ref={field}
      accessibilityLabel={props.label}
      onSelectionChange={() => keepScrollOff(field.current, { lines: 0, columns: props.scrollOff ?? 10 })}
      // react-native-web turns dataSet into data-* attributes; native ignores it
      {...({ dataSet: { listRow: "field" } } as object)}
      value={draft}
      placeholder={props.placeholder}
      placeholderTextColor={theme.colors.dim}
      secureTextEntry={props.secure === true}
      autoFocus={props.autoFocus === true}
      autoCapitalize="none"
      autoCorrect={false}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
        if (props.appliesOnEnter === true) {
          setDraft(props.value);
        } else {
          // what is typed stands
        }
        props.onBlur?.();
      }}
      onChangeText={(text) => {
        if (props.maxChars !== undefined && characters(text) > props.maxChars && characters(text) > characters(draft)) {
          setDraft(draft); // longer than the field may be: as it was
        } else {
          setDraft(text);
          props.onChange(text);
        }
      }}
      onSubmitEditing={() => props.onSubmit?.(draft)}
      onKeyPress={(event) => {
        const key = event.nativeEvent.key;
        if (key === "Escape") {
          props.onEscape?.();
        } else if ((key === "ArrowUp" || key === "ArrowDown") && props.onArrow !== undefined) {
          event.preventDefault();
          props.onArrow(key === "ArrowUp" ? "up" : "down");
        } else {
          // the field's own key
        }
      }}
      style={[fontOf(theme.chrome), { flex: 1, color: theme.colors.text, padding: 0, margin: 0, borderBottomWidth: 1, borderColor: theme.colors.borderMuted, outlineStyle: "none" as never }]}
    />
  );
}
