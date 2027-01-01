// The main area: one component at a time (the transcript, a task's output, choosing a folder), in a
// scroll view. The slot hands its component's lines through untouched — a container would copy a
// long transcript at every frame. While the transcript is shown its model decides the place
// (transcript-viewport.ts): the reader's scrolling goes to it, and the transcript puts the scroll
// view where it says at each frame. The scroll view tells when it moves (pi-tui redraws a scroll by
// itself without asking the components).

import { ScrollView, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";

export class MainSlot implements Component {
  private child: Component | undefined;

  show(component: Component): void {
    this.child = component;
  }

  get shown(): Component | undefined {
    return this.child;
  }

  invalidate(): void {
    this.child?.invalidate();
  }

  render(width: number): readonly string[] {
    return this.child?.render(width) ?? [];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.child?.handleMouse?.(event);
  }
}

/** ScrollView's own fields this view reaches (pi-tui keeps them private). */
type ScrollState = { currentScrollTop: number; followingEnd: boolean };

/** What decides the place of the component shown (the transcript's model): the reader's scrolling goes to it. */
export type ScrollDriver = {
  scrollBy(lines: number): number;
  scrollTo(line: number): void;
  jump(target: "start" | "end"): void;
  /** The place for the height the layout gives (known only after the component drew): its top line. */
  topFor(height: number): number;
};

export class MainScroll extends ScrollView {
  private readonly moved: () => void;
  /** A frame that draws the components again (the window's requestRender, not a view's frame that reuses their output). */
  private readonly redraw: () => void;
  /** The model of the component shown, when it has one; otherwise the scroll view keeps its own place. */
  driver: ScrollDriver | undefined;

  constructor(slot: MainSlot, moved: () => void, redraw: () => void) {
    super(slot, { follow: "end", primary: true });
    this.moved = moved;
    this.redraw = redraw;
  }

  override scrollTo(scrollTop: number, options?: { disableFollow?: boolean }): void {
    if (this.driver !== undefined) {
      this.driver.scrollTo(scrollTop);
    } else {
      super.scrollTo(scrollTop, options);
    }
    this.moved();
  }

  override scrollBy(lines: number): number {
    const rest = this.driver !== undefined ? this.driver.scrollBy(lines) : super.scrollBy(lines);
    this.moved();
    return rest;
  }

  override scrollToStart(): void {
    if (this.driver !== undefined) {
      this.driver.jump("start");
    } else {
      super.scrollToStart();
    }
    this.moved();
  }

  override scrollToEnd(): void {
    if (this.driver !== undefined) {
      this.driver.jump("end");
    } else {
      super.scrollToEnd();
    }
    this.moved();
  }

  /**
   * The layout's heights. The transcript draws before the layout gives it its height: a new height
   * takes its place for that height in this frame, and draws it again after (the blocks it brings) —
   * a frame that renders the components again: the layout's own request (a view's frame) reuses the
   * transcript's lines as they were drawn for the old height, the blocks the new one brings not drawn.
   * Any other component shown is drawn again for a new height too: one that draws by the height it
   * has (a task's terminal, cut to the room the main area gives it) was drawn for the old one.
   */
  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    const before = this.viewportHeight;
    super.updateLayout(contentHeight, viewportHeight, requestRender);
    const driver = this.driver;
    if (this.viewportHeight === before) {
      // the same height: drawn for it
    } else if (driver !== undefined) {
      const state = this as unknown as ScrollState;
      state.currentScrollTop = Math.max(0, Math.min(driver.topFor(this.viewportHeight), Math.max(0, contentHeight - this.viewportHeight)));
      setImmediate(this.redraw); // after this frame: a request made while it is drawn is part of it
    } else {
      setImmediate(this.redraw); // the scroll view keeps its own place; the component drawn again for the height
    }
  }

  /** The place the component's model decided, as it draws (the layout clamps it to the height right after). */
  place(top: number, following: boolean): void {
    const state = this as unknown as ScrollState;
    state.currentScrollTop = top;
    state.followingEnd = following;
  }
}
