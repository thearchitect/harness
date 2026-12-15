// What scrolls in the app, on a page: a ScrollView whose browser scrollbar is hidden
// (`data-scrollable`, theme/page.web.ts) and a thumb of its own drawn over a lane at the right edge,
// which the content keeps free — the thumb never covers text, and its coming and going never
// changes the content's width. The thumb is always there while there is something to scroll: thin,
// half transparent in the theme's `scrollbarThumb`, wider and stronger under the pointer or while
// dragged. Dragging it scrolls, a press on the lane beside it pages; either is a scroll of the
// page's own, as the wheel's is.

import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { ScrollView, StyleSheet, View, type ScrollViewProps } from "react-native";
import { useTheme } from "../theme/theme.tsx";

type ScrollNode = ComponentRef<typeof ScrollView>;

export type ScrollableProps = Omit<ScrollViewProps, "horizontal"> & { ref?: Ref<ScrollNode>; children?: ReactNode };

/** The lane at the right edge the content keeps free for the thumb, beyond its own padding. */
const LANE = 8;

/** The lane, for a row beside what scrolls that keeps its column (the strip's fixed `session`). */
export const SCROLL_LANE = LANE;
/** The thumb: its width at rest and under the pointer, its shortest length. */
const THUMB = { rest: 6, active: 7, min: 24 };
const OPACITY = { rest: 0.35, active: 0.6 };

type Thumb = { top: number; height: number };

/** Where the thumb is for a node's scroll: undefined when all of it is in sight. */
function thumbOf(node: HTMLElement): Thumb | undefined {
  const { scrollTop, scrollHeight, clientHeight } = node;
  if (scrollHeight <= clientHeight + 1) {
    return undefined;
  } else {
    const height = Math.max(THUMB.min, (clientHeight * clientHeight) / scrollHeight);
    const top = ((clientHeight - height) * scrollTop) / (scrollHeight - clientHeight);
    return { top, height };
  }
}

/** The right padding a content's style asks for. */
function rightPadding(style: ScrollViewProps["contentContainerStyle"]): number {
  const flat = StyleSheet.flatten(style) ?? {};
  const padding = flat.paddingRight ?? flat.paddingHorizontal ?? flat.padding ?? 0;
  return typeof padding === "number" ? padding : 0;
}

function setRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref !== undefined && ref !== null) {
    (ref as { current: T | null }).current = value;
  } else {
    // nobody asked for it
  }
}

export function Scrollable({ ref, style, contentContainerStyle, children, ...props }: ScrollableProps) {
  const theme = useTheme();
  const scroll = useRef<ScrollNode | null>(null);
  const lane = useRef<ComponentRef<typeof View>>(null);
  const [thumb, setThumb] = useState<Thumb | undefined>(undefined);
  const [active, setActive] = useState({ hover: false, drag: false });
  const scrollRef = useCallback(
    (value: ScrollNode | null) => {
      scroll.current = value;
      setRef(ref, value);
    },
    [ref],
  );

  // the thumb follows the scroll and the sizes of the window and of what it shows
  useEffect(() => {
    const node = (scroll.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.();
    if (!(node instanceof HTMLElement)) {
      return undefined;
    } else {
      const update = (): void =>
        setThumb((current) => {
          const next = thumbOf(node);
          return next?.top === current?.top && next?.height === current?.height ? current : next;
        });
      node.addEventListener("scroll", update, { passive: true });
      const sizes = new ResizeObserver(update);
      sizes.observe(node);
      for (const child of node.children) {
        sizes.observe(child);
      }
      update();
      return () => {
        node.removeEventListener("scroll", update);
        sizes.disconnect();
      };
    }
  }, []);

  // the pointer on the lane: the thumb dragged, or a page toward the press
  useEffect(() => {
    const node = (scroll.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.();
    const track = lane.current as unknown;
    if (!(node instanceof HTMLElement) || !(track instanceof HTMLElement)) {
      return undefined;
    } else {
      let drag: { pointer: number; y: number; scrollTop: number } | undefined;
      const down = (event: PointerEvent): void => {
        const at = thumbOf(node);
        const y = event.clientY - track.getBoundingClientRect().top;
        if (at === undefined) {
          // nothing to scroll
        } else if (y >= at.top && y <= at.top + at.height) {
          drag = { pointer: event.pointerId, y: event.clientY, scrollTop: node.scrollTop };
          track.setPointerCapture(event.pointerId);
          setActive((current) => ({ ...current, drag: true }));
        } else {
          node.scrollTop += (y < at.top ? -1 : 1) * node.clientHeight * 0.9;
        }
        event.preventDefault();
      };
      const move = (event: PointerEvent): void => {
        const at = thumbOf(node);
        if (drag === undefined || event.pointerId !== drag.pointer || at === undefined) {
          // not a drag of the thumb
        } else {
          const room = node.clientHeight - at.height;
          node.scrollTop = drag.scrollTop + ((event.clientY - drag.y) * (node.scrollHeight - node.clientHeight)) / Math.max(1, room);
        }
      };
      const up = (event: PointerEvent): void => {
        if (drag !== undefined && event.pointerId === drag.pointer) {
          drag = undefined;
          setActive((current) => ({ ...current, drag: false }));
        } else {
          // another pointer
        }
      };
      const enter = (): void => setActive((current) => ({ ...current, hover: true }));
      const leave = (): void => setActive((current) => ({ ...current, hover: false }));
      track.addEventListener("pointerdown", down);
      track.addEventListener("pointermove", move);
      track.addEventListener("pointerup", up);
      track.addEventListener("pointercancel", up);
      track.addEventListener("pointerenter", enter);
      track.addEventListener("pointerleave", leave);
      return () => {
        track.removeEventListener("pointerdown", down);
        track.removeEventListener("pointermove", move);
        track.removeEventListener("pointerup", up);
        track.removeEventListener("pointercancel", up);
        track.removeEventListener("pointerenter", enter);
        track.removeEventListener("pointerleave", leave);
      };
    }
  }, []);

  const strong = active.hover || active.drag;
  return (
    <View style={[{ position: "relative", minHeight: 0 }, style]}>
      <ScrollView
        ref={scrollRef}
        {...props}
        {...({ dataSet: { scrollable: "" } } as object)}
        style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}
        contentContainerStyle={[contentContainerStyle, { paddingRight: rightPadding(contentContainerStyle) + LANE }]}
      >
        {children}
      </ScrollView>
      <View
        ref={lane}
        aria-hidden
        {...({ dataSet: { scrollLane: "" } } as object)}
        style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: LANE, display: thumb === undefined ? "none" : "flex" }}
      >
        {thumb !== undefined ? (
          <View
            {...({ dataSet: { scrollThumb: "" } } as object)}
            style={{
              position: "absolute",
              top: thumb.top,
              height: thumb.height,
              right: 1,
              width: strong ? THUMB.active : THUMB.rest,
              borderRadius: THUMB.active / 2,
              backgroundColor: theme.colors.scrollbarThumb,
              opacity: strong ? OPACITY.active : OPACITY.rest,
            }}
          />
        ) : null}
      </View>
    </View>
  );
}
