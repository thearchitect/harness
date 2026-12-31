// The window's pi-tui screen, told of every press of the pointer first, wherever it lands (a click
// elsewhere closes a separator's name field). pi-tui takes the pointer's bytes in its own input
// listener, before the window's, and sends every press first to its overlays' dispatch — a
// protected method pi-internals.test.ts holds it to.

import { TuiAltScreen, type TuiMouseEvent } from "@earendil-works/pi-tui";

export class WindowTui extends TuiAltScreen {
  /** A press of the pointer, before any component has it. */
  onPress: (event: TuiMouseEvent) => void = () => undefined;

  protected override dispatchMouseToOverlay(event: TuiMouseEvent) {
    if (event.type === "press") {
      this.onPress(event);
    } else {
      // a move, a release, a drag, the wheel: not a press
    }
    return super.dispatchMouseToOverlay(event);
  }
}
