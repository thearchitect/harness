// The editor's zone (plan A25): the editor, or in its place an interaction or a list to choose from.
// Above it, on the editor's width: the queue and the completions of `/commands` and `@files`.

import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { keepScrollOff } from "./web-events";
import { Pressable, Text, TextInput, View, type TextInputKeyPressEvent } from "react-native";
import { filterPickerItems, pickerHints, searchCountText, type EditorZone as Zone, type KeyHint, type ModelRow, type Picker, type PickerItem, type SearchZone, type StatusLine, type Zones } from "#client/workbench/workbench.ts";
import { LineField } from "./LineField.tsx";
import { Scrollable } from "./Scrollable";
import { SPINNER_MS, spinnerFrame } from "#client/spinner.ts";
import type { RunMode } from "#protocol/state.ts";
import type { Token } from "../theme/theme.tsx";
import type { BridgedComponent } from "#protocol/hap.ts";
import { MODE_COLOR_HEX } from "#protocol/modes.ts";
import { fontOf, useTheme } from "../theme/theme.tsx";
import { InteractionBlock } from "./Interactions.tsx";
import { HubDialogBlock } from "./HubDialog.tsx";
import { KeysDialogBlock } from "./KeysDialog.tsx";
import { ChatField } from "./ChatField.tsx";
import type { CompletionSource } from "#client/input/completion.ts";
import type { DraftField } from "#client/workbench/drafts.ts";
import type { DeviceActions } from "./Shell.tsx";
import { Button, Dialog, Frame, ListRow, T, TitledLine } from "./primitives.tsx";

/** A key press; on web it carries the modifiers. */
type KeyEvent = TextInputKeyPressEvent & { nativeEvent: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean } };

/** A hint line as the TUI draws it: each key dim, what it does muted. */
export function HintLine({ hints }: { hints: KeyHint[] }) {
  return (
    <T lines={1}>
      {hints.map((hint, index) => (
        <T key={hint.key}>
          {index > 0 ? <T color="dim"> · </T> : null}
          <T color="dim">{hint.key}</T>
          <T color="muted">{` ${hint.does}`}</T>
        </T>
      ))}
    </T>
  );
}

/** A picker's rows under a filter; a list that takes typed values offers the text itself first. */
function pickerRows(picker: Picker, filter: string): PickerItem[] {
  const matching = filterPickerItems(picker.items, filter);
  const typed = filter.trim();
  return picker.custom !== undefined && typed !== "" && !matching.some((item) => item.value === typed) ? [{ value: typed, label: typed, description: picker.custom }, ...matching] : matching;
}

/**
 * A list in the editor's place, as the TUI shows it: the scopes (Favorites | All) switched with Tab
 * or a click, the filter field, ↑/↓ moving the selection, Enter choosing, Esc cancelling, the hint line.
 */
function PickerBlock({
  picker,
  current,
  onClose,
  onScope,
  onThinking,
  onFavorite,
  onDefault,
}: {
  picker: Picker;
  /** The picker as the workbench has it now: keys act on it, not on the frame last drawn (a redraw comes once a frame). */
  current: () => Picker | undefined;
  onClose: () => void;
  onScope: () => void;
  onThinking: (value: string, delta: 1 | -1) => void;
  onFavorite: (value: string) => void;
  onDefault: (value: string) => void;
}) {
  const theme = useTheme();
  // the filter and the selection as the keys left them, read by the keys at once (a frame drawn
  // between two keys is not waited for); the state draws them
  const [filter, setFilterState] = useState("");
  const [selected, setSelectedState] = useState(Math.max(0, picker.items.findIndex((item) => item.value === picker.initial)));
  const filterNow = useRef(filter);
  const selectedNow = useRef(selected);
  const setFilter = (value: string): void => {
    filterNow.current = value;
    setFilterState(value);
  };
  const setSelected = (value: number): void => {
    selectedNow.current = value;
    setSelectedState(value);
  };
  const models = picker.models;
  // a click on a star or an arrow leaves the keyboard in the filter: Enter still chooses
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const thenFilter = (act: () => void) => (): void => {
    act();
    field.current?.focus();
  };
  const items = pickerRows(picker, filter);
  const index = Math.min(selected, Math.max(0, items.length - 1));
  const scopes = picker.scopes !== undefined && picker.scopes.length > 1 ? picker.scopes : undefined;
  // the rows as they are now (another scope may not be drawn yet), the selection kept within them
  const liveRows = (): { rows: PickerItem[]; at: number } => {
    const live = current();
    const rows = pickerRows(live !== undefined && live.id === picker.id ? live : picker, filterNow.current);
    return { rows, at: Math.min(selectedNow.current, Math.max(0, rows.length - 1)) };
  };
  const onKeyPress = (event: KeyEvent): void => {
    const key = event.nativeEvent.key;
    const { rows, at } = liveRows();
    if (key === "Escape") {
      onClose();
    } else if (key === "Tab" && scopes !== undefined) {
      event.preventDefault();
      setSelected(0);
      onScope();
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      setSelected(rows.length === 0 ? 0 : (at + (key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
    } else if (models !== undefined && (key === "ArrowLeft" || key === "ArrowRight")) {
      // a model list's ←/→: the selected row's thinking level, never the filter's cursor
      event.preventDefault();
      if (rows[at] !== undefined) {
        onThinking(rows[at].value, key === "ArrowLeft" ? -1 : 1);
      } else {
        // no row to change
      }
    } else if (models !== undefined && key === " " && ((event.nativeEvent as { ctrlKey?: boolean }).ctrlKey === true || (event.nativeEvent as { altKey?: boolean }).altKey === true)) {
      // a model list's Ctrl+Space (Alt+Space): the selected row, at its level, the model new sessions start with
      event.preventDefault();
      if (rows[at] !== undefined) {
        onDefault(rows[at].value);
      } else {
        // no row to make the default
      }
    } else if (models !== undefined && key === " ") {
      // a model list's Space: the selected row's star
      event.preventDefault();
      if (rows[at] !== undefined) {
        onFavorite(rows[at].value);
      } else {
        // no row to star
      }
    } else {
      // typing filters
    }
  };
  return (
    <Frame title={picker.title} tone="accent">
      {scopes !== undefined ? (
        <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 4 }}>
          <T color="muted">Scope:</T>
          {scopes.map((scope, scopeIndex) => (
            <Pressable key={scope.title} accessibilityRole="tab" accessibilityState={{ selected: scopeIndex === (picker.scope ?? 0) }} onPress={() => (scopeIndex === (picker.scope ?? 0) ? undefined : onScope())}>
              <T color={scopeIndex === (picker.scope ?? 0) ? "accent" : "muted"}>{scope.title}</T>
            </Pressable>
          ))}
        </View>
      ) : null}
      <TextInput
        ref={field}
        accessibilityLabel={`Filter ${picker.title}`}
        autoFocus
        value={filter}
        onChangeText={(text) => {
          setFilter(text);
          setSelected(0);
        }}
        onSubmitEditing={() => {
          const { rows, at } = liveRows();
          if (rows[at] !== undefined) {
            void picker.choose(rows[at].value);
          } else {
            // nothing to choose
          }
        }}
        onKeyPress={onKeyPress}
        placeholder={picker.custom !== undefined ? `filter, or type ${picker.custom}` : "filter"}
        placeholderTextColor={theme.colors.dim}
        style={[fontOf(theme.chrome), { color: theme.colors.text, borderBottomWidth: 1, borderColor: theme.colors.borderMuted, padding: 2 }]}
      />
      <Scrollable accessibilityRole="list" style={{ maxHeight: 320 }}>
        {models !== undefined && picker.items.length === 0 ? <T color="dim">No favorites: space stars a model</T> : null}
        {items.slice(0, 200).map((item, itemIndex) => (
          <ListRow key={item.value} label={item.label} selected={itemIndex === index} onPress={() => void picker.choose(item.value)}>
            {models !== undefined ? <Star row={models.row(item.value)} onPress={thenFilter(() => onFavorite(item.value))} locked={models.locked} /> : null}
            <T lines={1} style={{ flexShrink: 1 }}>
              {item.label}
            </T>
            {item.description !== undefined ? (
              <T color="dim" lines={1} style={{ marginLeft: 12, flexShrink: 2 }}>
                {item.description}
              </T>
            ) : null}
            {models !== undefined ? <Level row={models.row(item.value)} selected={itemIndex === index} onStep={(delta) => thenFilter(() => onThinking(item.value, delta))()} /> : null}
          </ListRow>
        ))}
      </Scrollable>
      <HintLine hints={pickerHints(picker)} />
    </Frame>
  );
}

/**
 * A model row's mark: ◉ the model new sessions start with (Ctrl+Space on the row), ★ a favorite, ☆
 * not; a press (or Space on the row) toggles the star; brighter under the pointer.
 */
function Star({ row, onPress, locked }: { row: ModelRow | undefined; onPress: () => void; locked: string | undefined }) {
  const [hover, setHover] = useState(false);
  if (row === undefined) {
    return <T style={{ width: 18 }}> </T>;
  } else {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={locked ?? (row.default ? "the default model" : row.favorite ? "remove from favorites" : "add to favorites")}
        disabled={locked !== undefined || row.default}
        onPress={onPress}
        onHoverIn={() => setHover(true)}
        onHoverOut={() => setHover(false)}
        style={{ width: 18 }}
      >
        <T color={row.default || (hover && locked === undefined) ? "accent" : row.favorite ? "warning" : "dim"}>{row.default ? "◉" : row.favorite ? "★" : "☆"}</T>
      </Pressable>
    );
  }
}

/** A model row's thinking level: `‹ level ›` on the selected row, each arrow a step; — for a model without levels. */
function Level({ row, selected, onStep }: { row: ModelRow | undefined; selected: boolean; onStep: (delta: 1 | -1) => void }) {
  const width = 12 * 8;
  if (row === undefined) {
    return <View style={{ width, marginLeft: "auto" as never }} />;
  } else if (row.level === undefined) {
    return (
      <T color="dim" style={{ width, marginLeft: "auto" as never, textAlign: "center" }}>
        —
      </T>
    );
  } else {
    const level = row.level;
    return (
      <View style={{ width, marginLeft: "auto" as never, flexDirection: "row", justifyContent: "center" }}>
        <Step glyph="‹" label="thinking lower" shown={selected} onPress={() => onStep(-1)} />
        <T color={selected ? "accent" : "dim"}>{` ${level} `}</T>
        <Step glyph="›" label="thinking higher" shown={selected} onPress={() => onStep(1)} />
      </View>
    );
  }
}

/** One arrow of a level: pressable on every row, drawn on the selected one and under the pointer. */
function Step({ glyph, label, shown, onPress }: { glyph: string; label: string; shown: boolean; onPress: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}>
      <T color="accent" style={{ opacity: hover || shown ? 1 : 0 }}>
        {glyph}
      </T>
    </Pressable>
  );
}

const STATUS_TONE: Record<StatusLine["level"], Token> = { info: "muted", warning: "warning", error: "error" };

/** The run's spinner, turning on its own (only it draws again each frame). */
function Spinner() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), SPINNER_MS);
    return () => clearInterval(timer);
  }, []);
  return <>{spinnerFrame(now)}</>;
}

export type SearchActions = { query(text: string): void; step(direction: 1 | -1): void; end(how: "stay" | "back"): void };

/**
 * The session's search in the editor's place: the query in the one single-line field (↑ older, ↓
 * newer, Enter stays at the match, Esc goes back), the keys (`↑ older` and `↓ newer` take a click),
 * and where it stands on the frame's line.
 */
function SearchBlock({ search, actions }: { search: SearchZone; actions: SearchActions }) {
  const count =
    search.query === "" ? (
      <T color="dim" lines={1}>
        type to search the session
      </T>
    ) : search.total === 0 ? (
      <T color="warning" lines={1}>
        {searchCountText(search)}
      </T>
    ) : (
      <T lines={1}>
        {search.wrapped ? <T color="dim">wrapped </T> : null}
        <T color="accent">{searchCountText(search)}</T>
      </T>
    );
  return (
    <Dialog title="search" right={count}>
      <LineField label="Search the session" value={search.query} autoFocus onChange={(text) => actions.query(text)} onSubmit={() => actions.end("stay")} onEscape={() => actions.end("back")} onArrow={(direction) => actions.step(direction === "up" ? -1 : 1)} />
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        <Pressable accessibilityRole="button" accessibilityLabel="older match" onPress={() => actions.step(-1)}>
          <T color="dim">↑ <T color="muted">older</T></T>
        </Pressable>
        <T color="dim">{" · "}</T>
        <Pressable accessibilityRole="button" accessibilityLabel="newer match" onPress={() => actions.step(1)}>
          <T color="dim">↓ <T color="muted">newer</T></T>
        </Pressable>
        <T color="dim">
          {" · enter "}
          <T color="muted">stay here</T>
          {" · esc "}
          <T color="muted">back</T>
        </T>
      </View>
    </Dialog>
  );
}

export function EditorZoneView(props: {
  zone: Zone;
  aboveEditor: Zones["aboveEditor"];
  /** The tab whose field shows (`hub/sessionId`). */
  tab: string;
  /** The tab's draft as its field shows it (drafts.ts). */
  field: DraftField;
  /** The draft is open in a prompt editor. */
  locked: boolean;
  onText: (text: string, tab: string) => void;
  onPasteFile: (text: string) => Promise<string>;
  onPasteFailed: (error: unknown) => void;
  /** The message to send. */
  onSubmit: (text: string) => void;
  /** Where the field's completion gets its offers (the workbench's). */
  source: CompletionSource;
  onCompleting: (open: boolean) => void;
  onAnswer: (interactionId: string, value: unknown) => void;
  /** A short word in the status line (copied, …). */
  onNotify: (message: string) => void;
  onClosePicker: () => void;
  /** The queued messages back into the field (queue.edit). */
  onEditQueue: () => void;
  /** The changed line pressed: the session reloads what it loaded. */
  onReload: () => void;
  /** A line about a row of the panel pressed: the panel opens on it. */
  onPanel: (row: NonNullable<StatusLine["panel"]>) => void;
  /** The picker as the workbench has it now (the zone's is the frame's). */
  currentPicker: () => Picker | undefined;
  onPickerScope: () => void;
  onPickerThinking: (value: string, delta: 1 | -1) => void;
  onPickerFavorite: (value: string) => void;
  onPickerDefault: (value: string) => void;
  /** An extension's component in the editor's place (ComponentView). */
  component: (component: BridgedComponent) => ReactNode;
  device: DeviceActions;
  /** Lines kept above and below the message's cursor (`ui.scrollOff.vertical`). */
  scrollOff: number;
  /** The mode the session runs in: the color of the run going on. */
  runMode: RunMode;
  /** The session's search: its query typed, a step between matches, its end. */
  search: SearchActions;
}) {
  const zone = props.zone;
  const theme = useTheme();
  return (
    <View style={{ gap: 4 }}>
      {props.aboveEditor.queue.length > 0 ? (
        // the queue is one control: a press takes its messages back into the field
        <ListRow label="Edit the queued messages" onPress={props.onEditQueue}>
          <View style={{ flexShrink: 1 }}>
            {props.aboveEditor.queue.map((queued, index) => (
              <T key={index} color="dim" lines={1}>{`${queued.kind === "steer" ? "steer" : "next"} › ${queued.text}`}</T>
            ))}
            <T color="dim" lines={1}>{props.aboveEditor.queueHint}</T>
          </View>
        </ListRow>
      ) : null}
      {props.aboveEditor.running !== undefined ? (
        <Text style={[fontOf(theme.chat), { color: MODE_COLOR_HEX[props.runMode] }]} numberOfLines={1}>
          <Spinner />
          {` ${props.aboveEditor.running}`}
        </Text>
      ) : null}
      {props.aboveEditor.changed !== undefined ? (
        // what changed of what the session loaded: it stays until a reload; a press reloads
        <ListRow label="Reload what changed" onPress={props.onReload}>
          <T color="warning" lines={1}>
            {props.aboveEditor.changed}
          </T>
        </ListRow>
      ) : null}
      {props.aboveEditor.status.map((line, index) => {
        const { panel } = line;
        const text = (
          <T key={`s${index}`} color={STATUS_TONE[line.level]} lines={1}>
            {line.text}
          </T>
        );
        return panel === undefined ? (
          text
        ) : (
          <ListRow key={`s${index}`} label={line.text} onPress={() => props.onPanel(panel)}>
            {text}
          </ListRow>
        );
      })}
      {props.aboveEditor.widgets.map((line, index) => (
        <T key={`w${index}`} color="muted" lines={1}>
          {line}
        </T>
      ))}
      {(() => {
        switch (zone.kind) {
          case "editor":
            return (
              <ChatField
                tab={props.tab}
                field={props.field}
                locked={props.locked}
                onText={props.onText}
                onPasteFile={props.onPasteFile}
                onPasteFailed={props.onPasteFailed}
                onSubmit={props.onSubmit}
                mode={zone.mode}
                source={props.source}
                onCompleting={props.onCompleting}
                device={props.device}
                scrollOff={props.scrollOff}
              />
            );
          case "interaction":
            return <InteractionBlock request={zone.request} from={zone.from} answer={(value) => props.onAnswer(zone.request.id, value)} notify={props.onNotify} />;
          case "picker":
            return (
              <Dialog title={zone.picker.title}>
                <PickerBlock key={zone.picker.id} picker={zone.picker} current={props.currentPicker} onClose={props.onClosePicker} onScope={props.onPickerScope} onThinking={props.onPickerThinking} onFavorite={props.onPickerFavorite} onDefault={props.onPickerDefault} />
              </Dialog>
            );
          case "hint":
            return (
              <T color="dim" lines={1}>
                {zone.hints.map((hint) => `${hint.key} ${hint.does}`).join(" · ")}
              </T>
            );
          case "component":
            // in our frame, its own lines inside
            return <Dialog title="extension">{props.component(zone.component)}</Dialog>;
          case "hub":
            return (
              <Dialog title={zone.dialog.title()}>
                <HubDialogBlock dialog={zone.dialog} />
              </Dialog>
            );
          case "keys":
            return (
              <Dialog title="keys">
                <KeysDialogBlock dialog={zone.dialog} />
              </Dialog>
            );
          case "search":
            return <SearchBlock search={zone.search} actions={props.search} />;
          case "none":
            return null; // a command's view: the shell draws no bottom for it
          default:
            throw new Error(`unknown editor zone: ${JSON.stringify(zone satisfies never)}`);
        }
      })()}
    </View>
  );
}
