// The actions of a file shown in the transcript (display_file's, an older send_file's), under its
// tool's box: small buttons in `muted`, the one under the pointer lit; a click on one acts. Beside
// them what the row knows of the file: changed on its hub since shown, or gone from it. The same
// actions by keyboard: `/files` (Workbench).

import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { FileAction, FileDrift } from "#client/files/files.ts";
import type { ShownCard } from "#protocol/documents/entries.ts";

/** What a row asks of its window: the actions of the session shown, what it knows of a file, an action taken. */
export type FileRowHost = {
  actions(): readonly FileAction[];
  drift(card: ShownCard): FileDrift | undefined;
  act(card: ShownCard, action: FileAction): void;
};

const GAP = "  ";

const DRIFT_TEXT: Record<FileDrift, string> = { changed: "changed since shown", gone: "not on the hub" };

export class FileActionsRow implements Component {
  readonly card: ShownCard;
  private readonly host: FileRowHost;
  private readonly theme: () => Theme;
  private readonly pad: () => number;
  private hover: FileAction | undefined;

  constructor(card: ShownCard, host: FileRowHost, theme: () => Theme, pad: () => number) {
    this.card = card;
    this.host = host;
    this.theme = theme;
    this.pad = pad;
  }

  /** Each action's columns in the row. */
  private places(): { action: FileAction; from: number; to: number }[] {
    let at = this.pad();
    return this.host.actions().map((action) => {
      const place = { action, from: at, to: at + action.length };
      at = place.to + GAP.length;
      return place;
    });
  }

  render(width: number): string[] {
    const actions = this.host.actions();
    if (actions.length === 0) {
      return [];
    } else {
      const theme = this.theme();
      const buttons = actions.map((action) => (action === this.hover ? theme.fg("accent", action) : theme.fg("muted", action))).join(GAP);
      const drift = this.host.drift(this.card);
      const said = drift !== undefined ? `${GAP}${theme.fg("warning", DRIFT_TEXT[drift])}` : "";
      return [truncateToWidth(`${" ".repeat(this.pad())}${buttons}${said}`, width)];
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const under = this.places().find((place) => event.x >= place.from && event.x < place.to)?.action;
    if (event.type === "move") {
      const changed = under !== this.hover;
      this.hover = under;
      return changed ? { handled: true, render: true } : under !== undefined ? { handled: true } : undefined;
    } else if (under === undefined) {
      return undefined; // between the buttons
    } else if (event.type === "click" && event.button === "left") {
      this.host.act(this.card, under);
      return { handled: true, render: true };
    } else if (event.type === "press") {
      return { handled: true }; // the click comes on release
    } else {
      return undefined; // another button, the wheel
    }
  }

  /** The pointer left the row: nothing lit. True when something was. */
  clearHover(): boolean {
    const had = this.hover !== undefined;
    this.hover = undefined;
    return had;
  }

  invalidate(): void {
    // drawn from its card and host at every render
  }
}
