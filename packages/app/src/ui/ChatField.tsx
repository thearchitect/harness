// The chat's field in the app, as the TUI's editor is (pi-tui's Editor in tui/chat-editor.ts): the
// same lines around it (the mode's color above and below, no sides), the same keys and the same
// meaning — words, undo, the tab's history on ↑/↓, a large paste kept as a file of the session (its
// path put in), completion of `/commands` and `@files` above the field (↑↓ choose, Tab or Enter put
// in, Esc closes). The model is the client's (input/chat-field.ts, input/completion.ts); the field's
// text is the tab's draft (workbench/drafts.ts): what is typed goes to it, and the draft's own
// replacements (its version grows) come in as an undoable step. The native field keeps typing,
// input methods and the system's keyboard. On a device without a keyboard its buttons show on its line.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, TextInput, useWindowDimensions, View, type TextInputSelectionChangeEvent } from "react-native";
import { ChatFieldModel, type FieldValue } from "#client/input/chat-field.ts";
import { pastesAsFile, spaced } from "#client/input/paste.ts";
import type { DraftField } from "#client/workbench/drafts.ts";
import { apply, opens, submitsOnEnter, suggest, type CompletionItem, type CompletionSource, type FieldState, type Suggestions } from "#client/input/completion.ts";
import { MODE_COLOR_HEX } from "#protocol/modes.ts";
import { fontOf, lineHeight, useTheme } from "../theme/theme.tsx";
import type { DeviceActions } from "./Shell.tsx";
import { HintLine } from "./EditorZone.tsx";
import { ListRow, T, TitledLine } from "./primitives.tsx";
import { Scrollable } from "./Scrollable";
import { caretOf, keepScrollOff, placeCaret, selecting, touchOnly, useFieldEvents, type FieldKey } from "./web-events";

/** The sent messages of each tab (`hub/sessionId`), newest first: its ↑ history, as the TUI keeps one per tab. */
const histories = new Map<string, string[]>();

/** The shown field's way to send (the window's "send" action, as Ctrl+Enter's). */
export const chatFieldSubmit: { current: (() => void) | undefined } = { current: undefined };

/** The shown field's way to take pasted text (the window's "paste" action: a large paste kept as a file as the browser's is). */
export const chatFieldPaste: { current: ((text: string) => void) | undefined } = { current: undefined };

/** Rows a page key moves in the completion (pi-tui's list shows five). */
const PAGE = 5;

function fieldState(value: FieldValue): FieldState {
  const before = value.text.slice(0, value.cursor).split("\n");
  return { lines: value.text.split("\n"), line: before.length - 1, col: before.at(-1)?.length ?? 0 };
}

function valueOf(field: FieldState): FieldValue {
  const text = field.lines.join("\n");
  const cursor = field.lines.slice(0, field.line).reduce((sum, line) => sum + line.length + 1, 0) + field.col;
  return { text, cursor };
}

/** An open completion: its offers, the one chosen, whether Tab asked, the field it was asked for. */
type Completion = { suggestions: Suggestions; selected: number; force: boolean; at: FieldValue };

export function ChatField(props: {
  /** The tab whose field this is (`hub/sessionId`): its history and its model. */
  tab: string;
  /** The tab's draft as its field shows it, and its version (drafts.ts). */
  field: DraftField;
  /** The draft is open in a prompt editor: the field takes no typing. */
  locked: boolean;
  /** What is typed in the tab's field (the tab named: a paste kept late may come after a switch). */
  onText: (text: string, tab: string) => void;
  /** A large paste kept as a file of the session: its path. */
  onPasteFile: (text: string) => Promise<string>;
  onPasteFailed: (error: unknown) => void;
  /** The message to send. */
  onSubmit: (text: string) => void;
  mode: keyof typeof MODE_COLOR_HEX;
  source: CompletionSource;
  /** Whether the completion is open (the window's keys leave its keys to it). */
  onCompleting: (open: boolean) => void;
  device: DeviceActions;
  /** Lines kept above and below the cursor while the text goes on (`ui.scrollOff.vertical`). */
  scrollOff: number;
}) {
  const theme = useTheme();
  const { height } = useWindowDimensions();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const models = useRef(new Map<string, ChatFieldModel>());
  const model = useMemo(() => {
    const known = models.current.get(props.tab);
    if (known !== undefined) {
      return known;
    } else {
      const history = histories.get(props.tab) ?? [];
      histories.set(props.tab, history);
      const made = new ChatFieldModel(history);
      models.current.set(props.tab, made);
      return made;
    }
  }, [props.tab]);
  // the value shown is its model's: a switch of tab shows the new tab's model at once, never the
  // last tab's text bound to it
  const [shown, setShown] = useState<{ model: ChatFieldModel; value: FieldValue }>({ model, value: model.value });
  const value = shown.model === model ? shown.value : model.value;
  const setValue = useCallback((next: FieldValue): void => setShown({ model, value: next }), [model]);
  const [completion, setCompletion] = useState<Completion | undefined>(undefined);
  const asked = useRef(0);
  const caret = useRef<number | undefined>(undefined);
  // as tall as its text, from one line up to 30% of the window (then it scrolls), as the TUI's
  const [contentHeight, setContentHeight] = useState(0);

  // the draft's own text (another device's, the prompt editor's, a prefill, a file's mention) comes
  // into the model when its version is one this tab's field has not taken: an undoable step
  const applied = useRef(new Map<string, number>());
  useEffect(() => {
    if (applied.current.get(props.tab) !== props.field.version) {
      applied.current.set(props.tab, props.field.version);
      setValue({ ...model.set(props.field.text) });
      caret.current = props.field.text.length;
    } else {
      setValue({ ...model.value }); // what is typed here: the model has it
    }
  }, [props.field.version, props.tab, model]);

  useLayoutEffect(() => {
    if (caret.current !== undefined) {
      placeCaret(field.current, caret.current);
      caret.current = undefined;
    } else {
      // the native field's own cursor
    }
    keepScrollOff(field.current, { lines: props.scrollOff, columns: 0 });
  });

  useEffect(() => props.onCompleting(completion !== undefined), [completion, props.onCompleting]);

  /** The model's value shown: the field, its cursor, the window's draft. */
  const show = useCallback(
    (next: FieldValue): void => {
      setValue({ ...next });
      caret.current = next.cursor;
      props.onText(next.text, props.tab);
    },
    [model, props.tab, props.onText],
  );

  const close = (): void => {
    asked.current += 1;
    setCompletion(undefined);
  };

  /** Asks what to offer now; `tab`: Tab asked (a single offer goes in at once). */
  const ask = useCallback(
    (force: boolean, tab: boolean): void => {
      const token = ++asked.current;
      const at = { ...model.value };
      void suggest(fieldState(at), props.source, force).then((suggestions) => {
        if (token !== asked.current || model.value.text !== at.text || model.value.cursor !== at.cursor) {
          return; // the field moved on meanwhile
        } else if (suggestions === undefined) {
          setCompletion(undefined);
        } else if (force && tab && suggestions.items.length === 1 && suggestions.items[0] !== undefined) {
          setCompletion(undefined);
          show(model.replace(valueOf(apply(fieldState(model.value), suggestions.items[0], suggestions.prefix))));
        } else {
          setCompletion({ suggestions, selected: 0, force, at });
        }
      });
    },
    [model, props.source, show],
  );

  /** After a change: an open completion follows it; one opens where typing opens it. */
  const follow = (next: FieldValue): void => {
    if (completion !== undefined) {
      ask(completion.force, false);
    } else if (opens(fieldState(next))) {
      ask(false, false);
    } else {
      // nothing completes here
    }
  };

  const submit = useCallback((): void => {
    close();
    const text = model.submit();
    setValue({ ...model.value });
    caret.current = 0;
    props.onText("", props.tab);
    if (text !== "") {
      props.onSubmit(text);
    } else {
      // nothing to send
    }
  }, [model, props.tab, props.onSubmit, props.onText]);

  useEffect(() => {
    chatFieldSubmit.current = submit;
    return () => {
      if (chatFieldSubmit.current === submit) {
        chatFieldSubmit.current = undefined;
      } else {
        // another field took its place
      }
    };
  }, [submit]);

  const choose = (item: CompletionItem, enter: boolean): void => {
    if (completion === undefined) {
      return; // nothing open
    } else {
      const before = fieldState(model.value);
      const sends = enter && submitsOnEnter(before, completion.suggestions.prefix);
      close();
      show(model.replace(valueOf(apply(before, item, completion.suggestions.prefix))));
      if (sends) {
        submit();
      } else {
        // put in: the message goes on
      }
    }
  };

  const onKey = (key: FieldKey): boolean => {
    const word = key.ctrl || key.alt;
    if (props.locked) {
      return false; // the prompt editor has the message: the window's keys only
    } else {
      return edit(key, word);
    }
  };

  const edit = (key: FieldKey, word: boolean): boolean => {
    // offers asked for the field as it was: typed on since, they wait for the field's own
    const fresh = completion !== undefined && completion.at.text === model.value.text && completion.at.cursor === model.value.cursor;
    const selected = fresh ? completion?.suggestions.items[completion.selected] : undefined;
    if (key.key === "Enter" && (key.ctrl || key.alt || key.meta)) {
      submit();
      return true;
    } else if (key.key === "Enter") {
      if (selected !== undefined) {
        choose(selected, true);
      } else {
        close();
        show(model.newline());
      }
      return true;
    } else if (key.key === "Tab" && !key.shift && !word) {
      if (selected !== undefined) {
        choose(selected, false);
      } else {
        ask(true, true);
      }
      return true;
    } else if (key.key === "Escape" && completion !== undefined) {
      close();
      return true;
    } else if ((key.key === "ArrowUp" || key.key === "ArrowDown" || key.key === "PageUp" || key.key === "PageDown") && completion !== undefined && !word) {
      const count = completion.suggestions.items.length;
      const step = key.key === "ArrowUp" ? -1 : key.key === "ArrowDown" ? 1 : key.key === "PageUp" ? -PAGE : PAGE;
      setCompletion({ ...completion, selected: Math.max(0, Math.min(count - 1, key.key.startsWith("Arrow") ? (completion.selected + step + count) % count : completion.selected + step)) });
      return true;
    } else if ((key.key === "ArrowUp" || key.key === "ArrowDown") && !word && !key.shift) {
      const next = key.key === "ArrowUp" ? model.up() : model.down();
      if (next !== undefined) {
        show(next);
        return true;
      } else {
        return false; // the native field moves the cursor
      }
    } else if ((key.key === "ArrowLeft" || key.key === "ArrowRight") && !key.shift && word) {
      show(key.key === "ArrowLeft" ? model.wordLeft() : model.wordRight());
      return true;
    } else if ((key.key === "Backspace" || key.key === "Delete") && selecting(field.current)) {
      return false; // a selection: the native field deletes it (the change comes as typing)
    } else if (key.key === "Backspace" || key.key === "Delete") {
      const next = key.key === "Backspace" ? (word ? model.deleteWordBackward() : model.backspace()) : word ? model.deleteWordForward() : model.deleteForward();
      show(next);
      follow(next);
      return true;
    } else if (word && key.code === "KeyZ") {
      close();
      show(model.undo());
      return true;
    } else {
      return false; // typing, and the window's keys
    }
  };

  const onPaste = (text: string): boolean => {
    close();
    if (props.locked) {
      return true; // the prompt editor has the message
    } else if (pastesAsFile(text)) {
      // kept as a file of the session: its path where the cursor is when it is kept
      const tab = props.tab;
      void props.onPasteFile(text).then((path) => {
        const at = model.value;
        const next = model.insert(spaced(path, at.text[at.cursor - 1] ?? "", at.text[at.cursor] ?? ""));
        setValue({ ...next });
        caret.current = next.cursor;
        props.onText(next.text, tab);
      }, props.onPasteFailed);
      return true;
    } else {
      show(model.paste(text));
      return true;
    }
  };

  useFieldEvents(field, onKey, onPaste);

  useEffect(() => {
    const paste = (text: string): void => {
      onPaste(text);
    };
    chatFieldPaste.current = paste;
    return () => {
      if (chatFieldPaste.current === paste) {
        chatFieldPaste.current = undefined;
      } else {
        // another field took its place
      }
    };
  });

  const onChangeText = (text: string): void => {
    const before = model.value;
    const grew = text.length - before.text.length;
    const cursor = caretOf(field.current) ?? Math.max(0, Math.min(text.length, before.cursor + grew));
    const next = model.typed({ text, cursor });
    setValue({ ...next });
    props.onText(next.text, props.tab);
    follow(next);
  };

  const onSelectionChange = (event: TextInputSelectionChangeEvent): void => {
    const at = event.nativeEvent.selection.start;
    if (at !== model.value.cursor && event.nativeEvent.selection.end === at) {
      model.typed({ text: model.value.text, cursor: at });
      if (completion !== undefined) {
        ask(completion.force, false);
      } else {
        // nothing open
      }
    } else {
      // the model's own cursor, or a selection
    }
    keepScrollOff(field.current, { lines: props.scrollOff, columns: 0 });
  };

  const color = MODE_COLOR_HEX[props.mode];
  const buttons = touchOnly();
  return (
    <View>
      {completion !== undefined ? (
        // above the field, which keeps the focus: one top line with the block's name, the list, its keys
        <View>
          <TitledLine title={completion.suggestions.kind} />
          <Scrollable accessibilityRole="list" accessibilityLabel="completions" style={{ maxHeight: PAGE * lineHeight(theme.chrome) * 2 }}>
            {completion.suggestions.items.slice(0, 100).map((item, index) => (
              <ListRow key={item.value} label={item.label} selected={index === completion.selected} onPress={() => choose(item, false)}>
                <T lines={1}>{item.label}</T>
                {item.description !== undefined ? (
                  <T color="dim" lines={1} style={{ marginLeft: 12, flexShrink: 1 }}>
                    {item.description}
                  </T>
                ) : null}
              </ListRow>
            ))}
          </Scrollable>
          <HintLine
            hints={[
              { key: "↑↓", does: "select" },
              { key: "tab", does: "insert" },
              { key: "esc", does: "close" },
            ]}
          />
        </View>
      ) : null}
      {props.locked ? <T color="dim">the message is open in the prompt editor: it comes back when the editor closes</T> : null}
      <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: color, flexDirection: "row", alignItems: "flex-end" }}>
        <TextInput
          ref={field}
          accessibilityLabel="Message"
          testID="message"
          editable={!props.locked}
          autoFocus
          multiline
          numberOfLines={1}
          value={value.text}
          onChangeText={onChangeText}
          onSelectionChange={onSelectionChange}
          onContentSizeChange={(event) => setContentHeight(event.nativeEvent.contentSize.height)}
          style={[
            fontOf(theme.chat),
            {
              flex: 1,
              color: theme.colors.text,
              height: Math.min(Math.max(lineHeight(theme.chat), contentHeight), Math.max(lineHeight(theme.chat) * 5, height * 0.3)),
              padding: 0,
              outlineStyle: "none" as never,
            },
          ]}
        />
        <View style={{ flexDirection: "row" }}>
          {buttons ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Attach files" onPress={props.device.attach} style={{ paddingHorizontal: 4 }}>
              <T color="muted">+</T>
            </Pressable>
          ) : null}
          {props.device.voice !== undefined ? (
            // a microphone has no key: its button shows wherever there is one
            <Pressable accessibilityRole="button" accessibilityLabel={props.device.recording ? "Stop recording" : "Record a voice message"} onPress={props.device.voice} style={{ paddingHorizontal: 4 }}>
              <T color={props.device.recording ? "error" : "muted"}>{props.device.recording ? "■" : "●"}</T>
            </Pressable>
          ) : null}
          {buttons ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Send" onPress={submit} style={{ paddingHorizontal: 6 }}>
              <T color="accent">⏎</T>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}
