// The multi-session screen (plan 10.5), drawn from the workbench's screen: the strip on the left in
// three blocks (the hubs, the chosen hub's sessions, the active session's items), the main area
// beside it (its zones top to bottom: main, above the editor, the editor, status, footer), the
// panel over the right edge. A narrow screen hides the strip behind a button that shows it over.

import * as Clipboard from "expo-clipboard";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { PanResponder, Platform, Pressable, TextInput, View } from "react-native";
import type { AgentModel } from "#client/model/agent-model.ts";
import { radioMark, type PanelId, type PanelItem, type PanelNote, type PanelView } from "#client/workbench/panel.ts";
import { PANEL_MIN_COLUMNS } from "#client/workbench/panel-size.ts";
import { tabGrid } from "#client/workbench/panel-tabs.ts";
import { taskStoppable } from "#client/workbench/task-view.ts";
import { type Item, type HubRow, type Screen, type SessionRow, type StatusLine, type Workbench } from "#client/workbench/workbench.ts";
import { MODE_COLOR_HEX } from "#protocol/modes.ts";
import { charWidth, fontOf, lineHeight, useTheme, type FontZone, type Token } from "../theme/theme.tsx";
import { EditorZoneView } from "./EditorZone.tsx";
import { NewSessionView } from "./NewSession.tsx";
import { ComponentView } from "./ComponentView.tsx";
import { TerminalView } from "./TerminalView.tsx";
import { LineField } from "./LineField.tsx";
import { SCROLL_LANE, Scrollable } from "./Scrollable";
import { Button, EndCell, FixedCell, FlexCell, GlyphMark, ListRow, T } from "./primitives.tsx";
import { TaskView } from "./TaskView.tsx";
import { Transcript } from "./Transcript.tsx";
import { documentLinks, ImageOverlay } from "./DisplayView.tsx";
import { focusMessage, focusPanel, useFocusWithin, useListKeys, usePanelKeys, useRowEvents } from "./web-events";

/** The strip: the hubs block as tall as its rows, then the sessions (two thirds) and the items (a third), divided by rules; each of the two scrolls by itself. */
function Strip({ screen, workbench, onMenu }: { screen: Screen; workbench: Workbench; onMenu: (menu: Menu) => void }) {
  const theme = useTheme();
  const rule = { borderTopWidth: 1, borderColor: theme.colors.borderMuted };
  return (
    <View style={{ flex: 1 }}>
      <HubsStrip hubs={screen.hubs} chosen={screen.hub} onChoose={(hub) => void workbench.chooseHub(hub)} onAdd={() => workbench.pairHub()} />
      <Scrollable style={[rule, { flex: 2 }]} contentContainerStyle={{ flexGrow: 1 }}>
        <Tabs screen={screen} workbench={workbench} onMenu={onMenu} />
      </Scrollable>
      <View style={[rule, { flex: 1 }]}>{screen.newSession === undefined ? <Items screen={screen} workbench={workbench} onMenu={onMenu} /> : null}</View>
    </View>
  );
}

/** The hubs block: one glyph each (◌ connecting, ⊘ offline, ◆ a session waits, ● something works), `+ add` last. */
export function HubsStrip({ hubs, chosen, onChoose, onAdd }: { hubs: HubRow[]; chosen: string | undefined; onChoose: (hub: string) => void; onAdd?: () => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useListKeys(ref);
  return (
    <View ref={ref} accessibilityRole="list" accessibilityLabel="hubs" style={{ paddingVertical: 4 }}>
      {hubs.map((hub) => (
        <ListRow key={hub.name} label={`hub ${hub.label}`} selected={hub.name === chosen} onPress={() => onChoose(hub.name)} events={{ title: hub.name }}>
          {hub.glyph !== "" ? <GlyphMark glyph={hub.glyph} /> : <FixedCell chars={2}> </FixedCell>}
          <FlexCell>{hub.label}</FlexCell>
        </ListRow>
      ))}
      {onAdd !== undefined ? (
        <ListRow label="Add a hub" onPress={onAdd}>
          <T color="muted" lines={1}>
            + add
          </T>
        </ListRow>
      ) : null}
    </View>
  );
}

function Tabs({ screen, workbench, onMenu }: { screen: Screen; workbench: Workbench; onMenu: (menu: Menu) => void }) {
  const menuOf = (index: number, x: number, y: number): void => {
    const tab = screen.tabs[index];
    onMenu({
      x,
      y,
      items: [
        ...(tab !== undefined ? [{ label: "Close", run: () => void workbench.closeTab(tab.index) }] : []),
        ...(tab?.agent !== undefined && tab.glyph === "●" ? [{ label: "Stop the run", run: () => void workbench.gotoTab(tab.index).then(() => workbench.act("run.abort")) }] : []),
        ...(tab !== undefined ? [{ label: "Copy the session id", run: () => void Clipboard.setStringAsync(tab.sessionId) }] : []),
      ],
    });
  };
  const at = (index: number): number => screen.tabs[index]?.index ?? index;
  const drop = (from: number, target: StripDrop): void => {
    const tab = screen.tabs[from];
    const onto = target.kind === "tab" ? screen.tabs[target.index] : undefined;
    if (tab === undefined) {
      // not a session's row
    } else if (target.kind === "tab") {
      if (onto !== undefined) {
        void workbench.dropTab(tab, { kind: "tab", tab: onto });
      } else {
        // no such row
      }
    } else {
      void workbench.dropTab(tab, target);
    }
  };
  return (
    <TabsStrip
      rows={screen.sessions}
      active={screen.active}
      naming={screen.naming}
      onName={(id) => workbench.openSeparatorName(id)}
      onApplyName={(id, text) => workbench.nameSeparator(id, text)}
      onCancelName={() => workbench.closeSeparatorName()}
      placing={screen.newSession !== undefined}
      onGoto={(index) => void workbench.gotoTab(at(index))}
      onNew={() => void workbench.act("tabs.new")}
      onMenu={menuOf}
      onDrop={drop}
      onClose={(index) => void workbench.closeTab(at(index))}
    />
  );
}

/** Where a session's row is dropped: onto a session's (its index among the tabs), onto a separator, onto `+ new`, or below the list. */
export type StripDrop = { kind: "tab"; index: number } | { kind: "separator"; id: string } | { kind: "new" } | { kind: "end" };

/** A context menu: where the pointer (or the long press) was, the row's actions. */
export type Menu = { x: number; y: number; items: { label: string; run: () => void }[] };

function MenuView({ menu, onClose }: { menu: Menu; onClose: () => void }) {
  const theme = useTheme();
  return (
    <View style={{ position: "absolute", inset: 0, zIndex: 10 } as never}>
      <Pressable accessibilityLabel="Close the menu" onPress={onClose} style={{ position: "absolute", inset: 0 } as never} />
      <View accessibilityRole="menu" style={{ position: "absolute", left: menu.x, top: menu.y, minWidth: 180, backgroundColor: theme.colors.cardBg, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 2, paddingVertical: 2 }}>
        {menu.items.map((item) => (
          <ListRow
            key={item.label}
            label={item.label}
            onPress={() => {
              onClose();
              item.run();
            }}
          >
            <T>{item.label}</T>
          </ListRow>
        ))}
      </View>
    </View>
  );
}

/**
 * The sessions block: one row per open session of the chosen hub, the glyph first, their blocks
 * divided by separators (a rule in the border's color that nothing selects, a named one's name in it;
 * a press opens its name's field in its line); `+ new` at the end of
 * the first block, where a new session goes; under the rows, the empty space down to the block's
 * bottom (a session dropped there makes a block of its own at the end). Indexes are the sessions'
 * among the tabs (the rows' tabs in order).
 */
export function TabsStrip({
  rows,
  active,
  naming,
  onName,
  onApplyName,
  onCancelName,
  placing = false,
  onGoto,
  onNew,
  onMenu,
  onDrop,
  onClose,
}: {
  rows: SessionRow[];
  active: number;
  /** The separator whose name is being typed (Screen.naming). */
  naming?: string | undefined;
  /** A press on a separator: its name's field opens. */
  onName?: (id: string) => void;
  /** Enter in the name's field. */
  onApplyName?: (id: string, text: string) => void;
  /** Esc in the name's field, or the focus gone from it. */
  onCancelName?: () => void;
  /** A new session is being placed: its row stands for it. */
  placing?: boolean;
  onGoto: (index: number) => void;
  onNew: () => void;
  onMenu?: (index: number, x: number, y: number) => void;
  /** A session's row (its index) dropped onto another row. */
  onDrop?: (from: number, target: StripDrop) => void;
  onClose?: (index: number) => void;
}) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useListKeys(ref, focusMessage);
  const tabs = rows.flatMap((row) => (row.kind === "tab" ? [row.tab] : []));
  return (
    <View ref={ref} accessibilityRole="tablist" accessibilityLabel="sessions" style={{ paddingVertical: 4, flexGrow: 1 }}>
      {rows.map((row) => {
        switch (row.kind) {
          case "separator":
            return (
              <SeparatorRow
                key={`separator/${row.id}`}
                name={row.name}
                naming={naming === row.id}
                {...(onName !== undefined ? { onName: () => onName(row.id) } : {})}
                {...(onApplyName !== undefined ? { onApply: (text: string) => onApplyName(row.id, text) } : {})}
                {...(onCancelName !== undefined ? { onCancel: onCancelName } : {})}
                {...(onDrop !== undefined ? { onDrop: (from: number) => onDrop(from, row) } : {})}
              />
            );
          case "new":
            return (
              <ListRow key="new" label="New session" selected={placing} onPress={onNew} {...(onDrop !== undefined ? { events: { drag: { onDrop: (from: number) => onDrop(from, { kind: "new" }) } } } : {})}>
                <T color={placing ? "accent" : "muted"} lines={1}>
                  {placing ? "› new session" : "+ new"}
                </T>
              </ListRow>
            );
          case "tab": {
            const tab = row.tab;
            const index = tabs.indexOf(tab);
            return (
              <View key={`${tab.hub}/${tab.sessionId}`}>
                <ListRow
                  label={`${tab.title}${tab.unavailable !== undefined ? ` (${tab.unavailable})` : ""}`}
                  selected={index === active}
                  // a click opens it; the keyboard stays where it was (never in the strip by the mouse)
                  onPress={() => {
                    onGoto(index);
                    focusMessage();
                  }}
                  events={{
                    title: `${tab.hub}:${tab.cwd}${tab.unavailable !== undefined ? ` — ${tab.unavailable}` : ""}`,
                    ...(onMenu !== undefined ? { onContextMenu: (x: number, y: number) => onMenu(index, x, y) } : {}),
                    ...(onClose !== undefined ? { onMiddleClick: () => onClose(index) } : {}),
                    ...(onDrop !== undefined ? { drag: { index, onDrop: (from: number) => onDrop(from, { kind: "tab", index }) } } : {}),
                  }}
                >
                  <GlyphMark glyph={tab.glyph} />
                  <FlexCell style={{ color: MODE_COLOR_HEX[tab.mode] }}>{tab.title}</FlexCell>
                </ListRow>
              </View>
            );
          }
          default:
            throw new Error(`unknown session row: ${JSON.stringify(row satisfies never)}`);
        }
      })}
      <BelowRows {...(onDrop !== undefined ? { onDrop: (from: number) => onDrop(from, { kind: "end" }) } : {})} />
    </View>
  );
}

/**
 * The empty space under the sessions' rows, down to the block's bottom (a row's height at least):
 * a session dropped there makes a block of its own at the end. Its own target, not the list's: a
 * drop on a row bubbles up through the list.
 */
function BelowRows({ onDrop }: { onDrop?: (from: number) => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useRowEvents(ref, onDrop !== undefined ? { drag: { onDrop } } : {});
  return <View ref={ref} accessibilityRole="none" accessibilityLabel="below the sessions" style={{ flexGrow: 1, minHeight: 22 }} />;
}

/**
 * A separator between two blocks of sessions: a rule in the border's color, a row's height; nothing
 * selects it, a session dropped onto it goes first in the block below. A named one has its name in
 * the rule from its second cell, `─name───`, in muted, cut with `…`. A press opens its name's field
 * there (at most the lane's cells less two): Enter names it, Esc or the focus gone elsewhere leaves
 * it as it was.
 */
function SeparatorRow({
  name,
  naming,
  onName,
  onApply,
  onCancel,
  onDrop,
}: {
  name: string | undefined;
  naming: boolean;
  onName?: () => void;
  onApply?: (text: string) => void;
  onCancel?: () => void;
  onDrop?: (from: number) => void;
}) {
  const theme = useTheme();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const cell = charWidth(theme.chrome);
  const [cells, setCells] = useState(0);
  // a press opens the field; while it is open, a press in it is its own (its cursor)
  const press = onName !== undefined && !naming ? { onPress: onName } : {};
  useRowEvents(ref, { ...press, ...(onDrop !== undefined ? { drag: { onDrop } } : {}) });
  const rule = (style: object) => <View style={[{ height: 1, backgroundColor: theme.colors.border }, style]} />;
  const left = rule({ width: cell });
  const rest = rule({ flex: 1, minWidth: cell });
  const ended = (): void => {
    focusMessage();
  };
  const line = naming ? (
    <>
      {left}
      {/* to the lane's end, as the TUI's: the name's cells, then the cursor's */}
      <View style={{ width: Math.max(1, cells - 1) * cell }}>
        <LineField
          label="separator name"
          value={name ?? ""}
          autoFocus
          appliesOnEnter
          maxChars={Math.max(1, cells - 2)}
          onChange={() => undefined}
          onSubmit={(text) => {
            onApply?.(text);
            ended();
          }}
          onEscape={() => {
            onCancel?.();
            ended();
          }}
          onBlur={() => onCancel?.()}
        />
      </View>
    </>
  ) : name !== undefined ? (
    <>
      {left}
      <T color="muted" lines={1} style={{ flexShrink: 1, maxWidth: Math.max(1, cells - 2) * cell }}>
        {name}
      </T>
      {rest}
    </>
  ) : (
    rule({ flex: 1 })
  );
  const row = (
    <View
      ref={ref}
      accessibilityRole="none"
      accessibilityLabel={name !== undefined ? `separator ${name}` : "separator"}
      onLayout={(event) => setCells(Math.floor((event.nativeEvent.layout.width - 12) / cell))}
      style={{ minHeight: 22, flexDirection: "row", alignItems: "center", paddingHorizontal: 6 }}
    >
      {line}
    </View>
  );
  // a phone has no mouse's press: the touch's start opens it
  return Platform.OS !== "web" && onName !== undefined && !naming ? <Pressable onPressIn={onName}>{row}</Pressable> : row;
}

function Items({ screen, workbench, onMenu }: { screen: Screen; workbench: Workbench; onMenu: (menu: Menu) => void }) {
  const tab = screen.tab;
  const menuOf = (item: Item, x: number, y: number): void => {
    const task = item.kind === "task" ? screen.tabModel?.state.tasks.find((candidate) => candidate.id === item.id) : undefined;
    onMenu({
      x,
      y,
      items: [
        ...(task !== undefined && taskStoppable(task) ? [{ label: "Stop", run: () => void workbench.stopTask(task.id) }] : []),
        { label: "Copy the id", run: () => void Clipboard.setStringAsync(item.id) },
      ],
    });
  };
  return <ItemsStrip items={screen.items} selected={screen.selected} onSelect={(id) => (tab !== undefined ? workbench.select(tab, id) : undefined)} onMenu={menuOf} />;
}

/**
 * The items block: `agent` (the session's own) first, fixed, then its tasks, commands and subagents
 * in one list that scrolls under it; a session's row (`agent`, a subagent) in its mode's color, a
 * command's in the text's.
 */
export function ItemsStrip({ items, selected, onSelect, onMenu }: { items: Item[]; selected: string | undefined; onSelect: (id: string) => void; onMenu?: (item: Item, x: number, y: number) => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useListKeys(ref);
  const row = (item: Item): ReactNode => (
    <ListRow
      key={item.id}
      label={item.kind === "subagent" && item.mode !== undefined ? `${item.label}, in ${item.mode.toUpperCase()}` : item.label}
      selected={item.id === selected}
      onPress={() => {
        onSelect(item.id);
        focusMessage();
      }}
      events={{ title: `${item.label} — ${item.detail}`, ...(onMenu !== undefined ? { onContextMenu: (x: number, y: number) => onMenu(item, x, y) } : {}) }}
    >
      <GlyphMark glyph={item.glyph} />
      <FlexCell style={item.mode !== undefined ? { color: MODE_COLOR_HEX[item.mode] } : undefined}>{item.label}</FlexCell>
      {item.detail !== "" ? <EndCell color="dim">{item.detail}</EndCell> : null}
    </ListRow>
  );
  const [session, ...tasks] = items;
  return (
    <View ref={ref} accessibilityRole="list" accessibilityLabel="session items" style={{ flex: 1, paddingTop: 4 }}>
      {session !== undefined ? <View style={{ paddingRight: SCROLL_LANE }}>{row(session)}</View> : null}
      <Scrollable style={{ flex: 1 }}>
        <View style={{ paddingBottom: 4 }}>{tasks.map(row)}</View>
      </Scrollable>
    </View>
  );
}

/** A panel row's value on the right: a toggle's switch, a value, a state, an action's hint. */
function PanelValue({ item }: { item: PanelItem }) {
  switch (item.kind) {
    case "toggle": {
      const note = item.note !== undefined ? ` ${item.note}` : "";
      const shown = item.on ? "●━━  on" : "━━○ off";
      return item.disabled === true ? (
        <T color="dim">{`${shown}${note}`}</T>
      ) : (
        <T color={item.on ? item.tone : "dim"}>
          {shown}
          <T color="dim">{note}</T>
        </T>
      );
    }
    case "radio": {
      const note = item.note !== undefined ? ` ${item.note}` : "";
      const shown = `${item.hint !== undefined ? `${item.hint}  ` : ""}${radioMark(item.on)}`;
      return item.disabled === true ? (
        <T color="dim">{`${shown}${note}`}</T>
      ) : (
        <T color={item.on ? "accent" : "dim"}>
          {shown}
          <T color="dim">{note}</T>
        </T>
      );
    }
    case "value": {
      const note = item.note !== undefined ? ` ${item.note}` : "";
      return item.disabled === true ? (
        <T color="dim">{`${item.value}${note}`}</T>
      ) : (
        <T color="muted">
          {item.value}
          <T color="dim">{note}</T>
        </T>
      );
    }
    case "state": {
      const note = item.note !== undefined ? ` ${item.note}` : "";
      return item.disabled === true ? (
        <T color="dim">{`${item.value}${note}`}</T>
      ) : (
        <T color={item.tone}>
          {item.value}
          <T color="dim">{note}</T>
        </T>
      );
    }
    case "text":
      return <T color="dim">{item.note ?? item.placeholder}</T>;
    case "field":
      return <T color="dim">{[...(item.below === true ? [] : [item.value]), ...(item.note !== undefined ? [item.note] : [])].join(" ")}</T>;
    case "action":
      // a row that asks for attention (an update's switch, its news) in its tone
      return <T color={item.tone !== undefined && item.disabled !== true ? item.tone : "dim"}>{item.hint}</T>;
    default:
      throw new Error(`unknown panel item: ${JSON.stringify(item satisfies never)}`);
  }
}

/**
 * A field of the panel. The session's name applies as it is typed (Workbench.editSessionName) and at
 * once when left; a field of the hub's settings or of this client's (the UI tab) applies with Enter
 * alone, and left without it shows the setting's value again. ↑/↓ move on to the next rows as on every row.
 */
function PanelField({ item, workbench }: { item: Extract<PanelItem, { kind: "text" | "field" }>; workbench: Workbench }) {
  const field =
    item.kind === "text" ? (
      <LineField
        label={`session ${item.label}`}
        value={item.value}
        placeholder={item.placeholder}
        onChange={(text) => workbench.editSessionName(text)}
        onSubmit={() => void workbench.commitSessionName()}
        onBlur={() => void workbench.commitSessionName()}
      />
    ) : (
      <LineField label={item.label} value={item.value} placeholder={item.placeholder} appliesOnEnter onChange={() => undefined} onSubmit={(text) => void workbench.submitPanelField(item.id, text)} />
    );
  const below = item.kind === "field" && item.below === true;
  return (
    <View style={{ flexDirection: below ? "column" : "row", alignItems: below ? "stretch" : "center", paddingHorizontal: 6, paddingVertical: 2 }}>
      <T style={{ marginRight: 8 }}>{item.label}</T>
      {below ? <View style={{ flexDirection: "row", paddingLeft: 12 }}>{field}</View> : field}
    </View>
  );
}

/** A row, and what it adds to its value: a long one of a field nobody can change here, its notes. */
function PanelRow({ item, workbench, apply }: { item: PanelItem; workbench: Workbench; apply: (id: PanelId) => void }) {
  const typed = (item.kind === "text" || item.kind === "field") && item.disabled !== true;
  const kept: PanelNote[] = item.kind === "field" && item.below === true && item.disabled === true && item.value !== "" ? [{ text: item.value }] : [];
  return (
    <View {...({ dataSet: { panelRow: item.id } } as object)}>
      {typed ? (
        <PanelField item={item} workbench={workbench} />
      ) : (
        <ListRow label={item.label} onPress={() => apply(item.id)}>
          <FlexCell color={item.disabled === true ? "dim" : item.kind === "action" && item.tone === "error" ? "error" : undefined}>{item.label}</FlexCell>
          <View style={{ flexShrink: 0, paddingLeft: 8 }}>
            <PanelValue item={item} />
          </View>
        </ListRow>
      )}
      {[...kept, ...(item.under ?? [])].map((note, index) => (
        <T key={index} color={note.tone ?? "dim"} style={{ paddingLeft: 18, paddingRight: 6 }}>
          {note.text}
        </T>
      ))}
    </View>
  );
}

/**
 * The panel's tabs, in the rows of the grid the TUI draws (panel-tabs.ts), each row's cells sharing its
 * width: the letters are the page's color on the theme's — the open one's accent, bold; a tab waiting
 * for the operator has its letters in its tone, open or not. The bar is no row: the keyboard never stays on it.
 */
function PanelTabs({ view, workbench, columns }: { view: PanelView; workbench: Workbench; columns: number }) {
  const theme = useTheme();
  const cell = charWidth(theme.chrome);
  const grid = tabGrid(view.tabs.map((tab) => ({ text: tab.label })), columns);
  return (
    <View accessibilityRole="tablist" style={{ marginBottom: 12, paddingHorizontal: 6, borderLeftWidth: 2, borderColor: "transparent" }}>
      {grid.map((row, index) => (
        <View key={index} style={{ flexDirection: "row", gap: cell, marginTop: index === 0 ? 0 : cell * 2 }}>
          {row.map(({ index: at }) => {
            const tab = view.tabs[at];
            const open = tab?.id === view.tab;
            return tab === undefined ? null : (
              <Pressable
                key={tab.id}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                aria-selected={open}
                focusable={false}
                onPress={() => workbench.showPanelTab(tab.id)}
                style={{ flex: 1, overflow: "hidden", backgroundColor: open ? theme.colors.accent : theme.colors.muted, outlineStyle: "none" as never }}
              >
                <T bold={open} lines={1} style={{ color: tab.tone !== undefined ? theme.colors[tab.tone] : theme.colors.pageBg, textAlign: "center" }}>
                  {tab.label}
                </T>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/**
 * The harness panel (Ctrl+\), as the TUI draws it: the tabs, the open one's sections and rows, the
 * cursor (Workbench.panelView); the accent border on the left. The keyboard is where the cursor is:
 * ↑/↓ go round the open tab's rows, ←/→ show the tab beside on its own row, Space or Enter apply,
 * Esc closes; a click applies a row or shows a tab, the pointer lights a row. A toggle keeps it open, an action closes it.
 */
function Panel({ workbench }: { workbench: Workbench }) {
  const theme = useTheme();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const cell = charWidth(theme.chrome);
  const [width, setWidth] = useState(PANEL_MIN_COLUMNS * cell);
  const view = workbench.panelView();
  usePanelKeys(ref, {
    move: (delta) => workbench.movePanel(delta),
    turn: (delta) => workbench.turnPanel(delta),
    select: (cursor) => workbench.selectPanel(cursor as PanelId),
    close: () => workbench.closeOverlay("panel"),
    cursor: () => workbench.panelView().cursor,
  });
  // in the commit that draws it: the panel never shows without the keyboard (a key pressed at once is its)
  useLayoutEffect(() => {
    focusPanel(ref.current, view.cursor);
  }, [view.cursor, view.tab]);
  useLayoutEffect(() => () => focusMessage(), []);
  const apply = (id: PanelId): void => void workbench.applyPanel(id).catch((error: unknown) => workbench.notify("error", error instanceof Error ? error.message : String(error)));
  return (
    <View
      ref={ref}
      accessibilityRole="menu"
      accessibilityLabel="harness panel"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "25%" as never, minWidth: Math.ceil(PANEL_MIN_COLUMNS * charWidth(theme.chrome)), backgroundColor: theme.colors.pageBg, borderLeftWidth: 1, borderColor: theme.colors.borderAccent, paddingVertical: 6 }}
    >
      {/* what the TUI's border, marker and indent take of the panel's columns */}
      <PanelTabs view={view} workbench={workbench} columns={Math.floor(width / cell) - 3} />
      <Scrollable style={{ flex: 1 }}>
        {view.sections.map((section) => (
          <View key={section.id} style={{ paddingBottom: 8 }}>
            <T color="muted" style={{ paddingHorizontal: 8 }}>
              {section.title.toUpperCase()}
            </T>
            {section.items.map((item) => (
              <PanelRow key={item.id} item={item} workbench={workbench} apply={apply} />
            ))}
          </View>
        ))}
      </Scrollable>
      <T color="dim" lines={1} style={{ paddingHorizontal: 8 }}>
        ←→ tab · ↑↓ row · space apply
      </T>
      <T color="dim" style={{ paddingHorizontal: 8 }}>
        esc close
      </T>
    </View>
  );
}

/** Under the field: the session's gate line (madness, its id, the panel's key), then where it runs and what it costs. */
function Footer({ screen }: { screen: Screen }) {
  const footer = screen.zones.footer;
  const agent = footer?.agent;
  const session = agent?.session;
  if (footer === undefined || agent === undefined || session === undefined) {
    return null; // a new session's folder, or a session starting: nothing of a session to tell
  } else {
    const state = agent.state;
    return (
      <View>
        <T color="dim" lines={1} style={{ paddingHorizontal: 6 }}>
          {"✻ "}
          {state.madness ? (
            <T color="error" bold>
              this is madness
            </T>
          ) : (
            "you shall not pass"
          )}
          {footer.account !== undefined ? ` ✻ ${footer.account}` : ""}
          {` ✻ session ${session.sessionId}`}
          {" ✻ ["}
          <T color="text">{footer.menuKey}</T>
          {"] for menu"}
        </T>
        <Place hub={footer.hub} session={session} />
      </View>
    );
  }
}

/** The session the footer tells of. */
type SessionOf = NonNullable<NonNullable<NonNullable<Screen["zones"]["footer"]>["agent"]>["session"]>;

function Place({ hub, session }: { hub: string; session: SessionOf }) {
  const parts = [
    hub,
    session.cwd,
    session.model !== undefined ? `${session.model.provider}/${session.model.id}` : undefined,
    session.thinkingLevel,
    session.usage.contextPercent !== undefined ? `${Math.round(session.usage.contextPercent)}%` : undefined,
    `$${session.usage.costUsd.toFixed(3)}`,
  ].filter((part): part is string => part !== undefined && part !== "");
  return (
    <T color="dim" lines={1} style={{ paddingHorizontal: 6 }}>
      {parts.join(" · ")}
    </T>
  );
}

/** What the device does with files the operator picks and the microphone (the platform's: browser.ts / browser.web.ts). */
export type DeviceActions = {
  attach(): void;
  /** Starts or stops recording a message; undefined where there is no microphone. */
  voice: (() => void) | undefined;
  recording: boolean;
};

function Main({ screen, workbench }: { screen: Screen; workbench: Workbench }) {
  const main = screen.zones.main;
  const agent = screen.agent;
  switch (main.kind) {
    case "transcript": {
      // the session shown: the tab's own, or a subagent's under its line
      const session = screen.session;
      const heading = main.heading !== undefined ? <T color="dim" lines={1}>{main.heading}</T> : null;
      const transcript =
        agent !== undefined ? (
        <Transcript
          key={`${session?.hub ?? ""}/${session?.sessionId ?? ""}`}
          agent={agent}
          expanded={screen.toolsExpanded}
          anchor={screen.view?.scroll}
          onAnchor={(scroll) => (session !== undefined ? workbench.updateView(session, { scroll }) : undefined)}
          onSight={(sight) => workbench.see(agent, sight)}
          search={screen.search}
          open={screen.view?.open}
          restore={screen.restore}
          onChooseMatch={(key) => workbench.chooseMatch(key)}
          primary
          reveal={screen.reveal}
        />
      ) : (
        // a session starting (its tab is there, its agent not yet)
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <T color="muted">starting...</T>
        </View>
      );
      return heading !== null ? (
        <View style={{ flex: 1 }}>
          {heading}
          {transcript}
        </View>
      ) : (
        transcript
      );
    }
    case "task":
      return <TaskView main={main} workbench={workbench} keys={screen.input === "task"} />;
    case "newSession":
      return <NewSessionView choice={main.choice} />;
    default:
      throw new Error(`unknown main zone: ${JSON.stringify(main satisfies never)}`);
  }
}

/** `ui.panes`: the strip's width in pixels. */
export type Panes = { left: number };

/** The strip's width unless dragged, and its bounds: in columns of the interface's font, whatever its size. */
const STRIP_COLUMNS = { initial: 20, min: 12, max: 46 };

function clampPane(width: number, chrome: FontZone): number {
  return Math.max(STRIP_COLUMNS.min * charWidth(chrome), Math.min(STRIP_COLUMNS.max * charWidth(chrome), Math.round(width)));
}

function panesOf(setting: unknown, chrome: FontZone): Panes {
  const value = (typeof setting === "object" && setting !== null ? setting : {}) as Partial<Panes>;
  return {
    left: typeof value.left === "number" ? clampPane(value.left, chrome) : Math.round(STRIP_COLUMNS.initial * charWidth(chrome)),
  };
}

/**
 * A strip's edge: the width follows the pointer while it is dragged (`onResize(delta, false)`) and is
 * kept when the drag ends (`onResize(delta, true)`). In a browser the edge captures the pointer, so a
 * drag goes on wherever the pointer goes; on a phone the responder holds the touch. The edge takes
 * 8 px, its line is 1 px.
 */
function Resizer({ label, onResize }: { label: string; onResize: (delta: number, done: boolean) => void }) {
  const theme = useTheme();
  const [hover, setHover] = useState(false);
  const [dragging, setDragging] = useState(false);
  const edge = useRef<ComponentRef<typeof View>>(null);
  // the latest onResize, read at each move: the window renders on every change of the hub's state
  const resize = useRef(onResize);
  resize.current = onResize;

  // a browser: pointer events on the edge, the pointer captured for the drag
  useEffect(() => {
    const node = edge.current as unknown;
    if (Platform.OS !== "web" || !(node instanceof HTMLElement)) {
      return undefined;
    } else {
      let drag: { pointer: number; x: number } | undefined;
      const down = (event: PointerEvent): void => {
        drag = { pointer: event.pointerId, x: event.clientX };
        node.setPointerCapture(event.pointerId);
        setDragging(true);
        event.preventDefault();
      };
      const move = (event: PointerEvent): void => {
        if (drag !== undefined && event.pointerId === drag.pointer) {
          resize.current(event.clientX - drag.x, false);
        } else {
          // the pointer passing over the edge
        }
      };
      const up = (event: PointerEvent): void => {
        if (drag !== undefined && event.pointerId === drag.pointer) {
          const delta = event.clientX - drag.x;
          drag = undefined;
          setDragging(false);
          resize.current(delta, true);
        } else {
          // another pointer
        }
      };
      node.addEventListener("pointerdown", down);
      node.addEventListener("pointermove", move);
      node.addEventListener("pointerup", up);
      node.addEventListener("pointercancel", up);
      return () => {
        node.removeEventListener("pointerdown", down);
        node.removeEventListener("pointermove", move);
        node.removeEventListener("pointerup", up);
        node.removeEventListener("pointercancel", up);
      };
    }
  }, []);

  // a phone: one responder for the strip's life (made anew in the middle of a drag, it would lose it)
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => Platform.OS !== "web",
        onMoveShouldSetPanResponder: () => Platform.OS !== "web",
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => setDragging(true),
        onPanResponderMove: (_event, gesture) => resize.current(gesture.dx, false),
        onPanResponderRelease: (_event, gesture) => {
          setDragging(false);
          resize.current(gesture.dx, true);
        },
        onPanResponderTerminate: (_event, gesture) => {
          setDragging(false);
          resize.current(gesture.dx, true);
        },
      }),
    [],
  );

  return (
    <View
      ref={edge}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      style={{ width: 8, marginHorizontal: -4, zIndex: 1, alignItems: "center", cursor: "col-resize" as never, ...({ touchAction: "none" } as object) }}
      {...responder.panHandlers}
    >
      <View style={{ width: 1, flex: 1, backgroundColor: hover || dragging ? theme.colors.accent : "transparent" }} />
    </View>
  );
}

/**
 * The strip's column. One that came over a narrow screen (the Sessions button) goes away once what
 * was pressed in it is done (the focus leaves it: a row pressed gives the field the focus back).
 */
function StripColumn({ width, overlay, onLeave, children }: { width: number; overlay: boolean; onLeave: () => void; children: ReactNode }) {
  const theme = useTheme();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const focused = useFocusWithin(ref);
  const was = useRef(focused);
  useEffect(() => {
    if (was.current && !focused) {
      onLeave();
    } else {
      // the keyboard came, or stays where it was
    }
    was.current = focused;
  }, [focused, onLeave]);
  return (
    <View
      ref={ref}
      accessibilityLabel="strip"
      style={[
        { width, borderRightWidth: 1, borderColor: theme.colors.borderMuted, backgroundColor: theme.colors.pageBg },
        overlay ? { position: "absolute", zIndex: 2, top: 0, bottom: 0, left: 0 } : null,
      ]}
    >
      {children}
    </View>
  );
}

export function Shell(props: {
  screen: Screen;
  workbench: Workbench;
  /** What is typed in a tab's field (`hub/sessionId`). */
  onEditorText: (text: string, tab: string) => void;
  /** The message to send. */
  onSubmit: (text: string) => void;
  /** Whether the field's completion is open (the window's keys leave its keys to it). */
  onCompleting: (open: boolean) => void;
  device: DeviceActions;
  /** `ui.panes` of this client's settings: the strips' widths. */
  panes: unknown;
  onPanes: (panes: Panes) => void;
}) {
  const theme = useTheme();
  const { screen, workbench } = props;
  const overlays = screen.zones.overlays;
  const saved = panesOf(props.panes, theme.chrome);
  // the strip's width while its edge is dragged: shown at once, kept when the drag ends
  const [dragged, setDragged] = useState<number | undefined>(undefined);
  const panes = dragged !== undefined ? { ...saved, left: dragged } : saved;
  const resizeStrip = (delta: number, done: boolean): void => {
    const width = clampPane(saved.left + delta, theme.chrome);
    if (done) {
      setDragged(undefined);
      props.onPanes({ ...saved, left: width });
    } else {
      setDragged(width);
    }
  };
  const leaveStrip = useMemo(() => () => workbench.closeOverlay("tabs"), [workbench]);
  const [menu, setMenu] = useState<Menu | undefined>(undefined);
  // a link of one of harness's documents to another: shown by the workbench too
  useEffect(() => {
    const open = (item: { hub: string; path: string }, href: string): void => void workbench.openDocumentLink(item, href);
    documentLinks.current = open;
    return () => {
      if (documentLinks.current === open) {
        documentLinks.current = undefined;
      } else {
        // another shell took it
      }
    };
  }, [workbench]);
  const closeImage = useMemo(() => () => workbench.closeImage(), [workbench]);
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.pageBg }}>
      {screen.strips.left || overlays.includes("tabs") ? (
        <StripColumn width={panes.left} overlay={overlays.includes("tabs")} onLeave={leaveStrip}>
          <Strip screen={screen} workbench={workbench} onMenu={setMenu} />
        </StripColumn>
      ) : null}
      {screen.strips.left && !overlays.includes("tabs") ? <Resizer label="Resize the strip" onResize={resizeStrip} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        {!screen.strips.left ? (
          <View style={{ flexDirection: "row", paddingHorizontal: 6, paddingVertical: 2 }}>
            <Button label="Sessions" onPress={() => workbench.toggleOverlay("tabs")} />
          </View>
        ) : null}
        <Main screen={screen} workbench={workbench} />
        {screen.zones.main.kind === "transcript" ? (
          // a blank line between the transcript and what follows it
          <View style={{ height: lineHeight(theme.chat) }} />
        ) : null}
        {screen.zones.editor.kind === "none" ? null : (
        <View style={{ paddingHorizontal: 8, paddingBottom: 4, gap: 2 }}>
          <EditorZoneView
            scrollOff={workbench.scrollOff().vertical}
            runMode={screen.agent?.state.mode ?? "plan"}
            search={{ query: (text) => workbench.setSearch(text), step: (direction) => workbench.stepSearch(direction), end: (how) => workbench.endSearch(how) }}
            zone={screen.zones.editor}
            aboveEditor={screen.zones.aboveEditor}
            field={screen.tab !== undefined ? workbench.draftField(screen.tab) : { text: "", version: 0 }}
            locked={screen.tab !== undefined && workbench.draftLocked(screen.tab)}
            onText={props.onEditorText}
            onPasteFile={(text) => (screen.tab !== undefined ? workbench.pasteFile(screen.tab, text) : Promise.reject(new Error("open a session to paste into")))}
            onPasteFailed={(error) => workbench.notify("error", `the paste was not kept: ${error instanceof Error ? error.message : String(error)}`)}
            onSubmit={props.onSubmit}
            tab={screen.tab !== undefined ? `${screen.tab.hub}/${screen.tab.sessionId}` : ""}
            source={workbench.completionSource()}
            onCompleting={props.onCompleting}
            onAnswer={(id, value) => void workbench.answer(id, value)}
            onNotify={(message) => workbench.notify("info", message)}
            onClosePicker={() => workbench.closePicker()}
            onEditQueue={() => void workbench.act("queue.edit")}
            onReload={() => void workbench.act("resources.reload")}
            onPanel={(row) => workbench.openPanel(row.id, { hub: row.hub })}
            currentPicker={() => workbench.picker}
            onPickerScope={() => workbench.nextPickerScope()}
            onPickerThinking={(value, delta) => workbench.pickerThinking(value, delta)}
            onPickerFavorite={(value) => void workbench.pickerFavorite(value)}
            onPickerDefault={(value) => void workbench.pickerDefault(value)}
            component={(component) => <ComponentView component={component} workbench={workbench} rows={20} />}
            device={props.device}
          />
          {Platform.OS !== "web" && screen.tab !== undefined ? (
            // a phone has no Ctrl/Alt+/: the session's terminal by touch
            <View style={{ flexDirection: "row" }}>
              <Button label="terminal" onPress={() => void workbench.act("terminal.toggle")} />
            </View>
          ) : null}
          <Footer screen={screen} />
          {screen.zones.extensionStatus !== undefined ? (
            <T color="dim" lines={1} style={{ paddingHorizontal: 6 }}>
              {screen.zones.extensionStatus}
            </T>
          ) : null}
        </View>
        )}
        {screen.terminal !== undefined ? (
          // over the main area: 86% of its width, centered, 2 lines from the top, above the footer
          <View style={{ position: "absolute", left: "7%" as never, right: "7%" as never, top: lineHeight(theme.chrome) * 2, bottom: lineHeight(theme.chrome) * 3, zIndex: 2 }}>
            <TerminalView terminal={screen.terminal} client={workbench.client} onHide={() => void workbench.act("terminal.toggle")} />
          </View>
        ) : null}
      </View>
      {screen.zones.componentOverlay !== undefined ? (
        <View style={{ position: "absolute", left: "10%" as never, right: "10%" as never, top: "10%" as never, bottom: "10%" as never, zIndex: 3, backgroundColor: theme.colors.pageBg, borderWidth: 1, borderColor: theme.colors.borderAccent, padding: 6 }}>
          <ComponentView component={screen.zones.componentOverlay} workbench={workbench} />
        </View>
      ) : null}
      {overlays.includes("panel") ? <Panel workbench={workbench} /> : null}
      {menu !== undefined ? <MenuView menu={menu} onClose={() => setMenu(undefined)} /> : null}
      {screen.image !== undefined ? <ImageOverlay image={screen.image} onClose={closeImage} /> : null}
    </View>
  );
}
