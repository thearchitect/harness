// The chat's field: pi-tui's editor with two of harness's own ways.
//   Completion (`/`, `@`) shows as a block above the field, not below it: one top line in the
//   `border` color with the block's name on it (commands, files), the list, a line of its keys;
//   the field stays where it is and keeps the focus.
//   The cursor keeps `scrollOff` lines above and below it while the text has them (the field shows
//   at most 30% of the terminal's rows and scrolls); at the text's ends it comes to the edge.
//   Enter on a command name's completion puts it in and sends it (pi-tui's own falls through to
//   Enter, which is a new line here: sending is Ctrl+Enter).
//   A large paste goes to the session as a file, its path into the field (client/input/paste.ts):
//   never pi-tui's `[paste #N]` marker, so the field's text is the whole message, the draft's.
//   While the draft is open in a prompt editor (here or in another window) the field takes no typing.

import { Editor, matchesKey, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { inCommandName } from "#client/input/completion.ts";
import { pastedText, pastesAsFile, spaced } from "#client/input/paste.ts";
import { cut } from "#extension/presentation/tui/cut.ts";

/** What pi-tui's editor keeps to itself and this one reads: its layout and what it drew last. */
type EditorInternals = {
  scrollOffset: number;
  paddingX: number;
  renderedVisibleLineCount: number;
  renderedAutocompleteHeight: number;
  autocompleteState: unknown;
  autocompletePrefix: string;
  /** pi-tui ≥ 1.11: the wrapped rows of a width (kept until the text or the width changes). */
  getVisualLayout(width: number): EditorLayout;
  findCurrentVisualLine(layout: EditorLayout): number;
};

type EditorLayout = { rows: unknown[] };

export type ChatEditorOptions = {
  border: (text: string) => string;
  dim: (text: string) => string;
  /** Lines kept above and below the cursor (`ui.scrollOff.vertical`). */
  scrollOff: () => number;
  /** Sends the message (the window's "send": Enter on a command name's completion). */
  submit: () => void;
  /** Whether the draft is open in a prompt editor: typing is told, not taken. */
  locked: () => boolean;
  /** Typing came while it is. */
  typedLocked: () => void;
  /** A large paste kept as a file of the session: its path. */
  pasteFile: (text: string) => Promise<string>;
  /** A paste that could not be kept. */
  pasteFailed: (error: unknown) => void;
};

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export class ChatEditor extends Editor {
  private readonly chat: ChatEditorOptions;
  private readonly host: TUI;

  constructor(tui: TUI, theme: ConstructorParameters<typeof Editor>[1], chat: ChatEditorOptions) {
    super(tui, theme, { paddingX: 0 });
    this.host = tui;
    this.chat = chat;
  }

  private get internals(): EditorInternals {
    return this as unknown as EditorInternals;
  }

  /** A bracketed paste coming in parts: what came of it so far. */
  private pasting: string | undefined;

  override handleInput(data: string): void {
    if (this.pasting !== undefined || data.includes(PASTE_START)) {
      this.takePaste(data);
    } else if (this.chat.locked()) {
      this.chat.typedLocked();
    } else {
      this.edit(data);
    }
  }

  /** A bracketed paste, whole once its end comes: small into the field as pi-tui takes it, large as a file's path. */
  private takePaste(data: string): void {
    const at = data.indexOf(PASTE_START);
    const before = this.pasting === undefined && at > 0 ? data.slice(0, at) : "";
    const collected = (this.pasting ?? "") + (this.pasting === undefined ? data.slice(at + PASTE_START.length) : data);
    const end = collected.indexOf(PASTE_END);
    if (before !== "") {
      this.handleInput(before);
    } else {
      // the paste starts the input
    }
    if (end === -1) {
      this.pasting = collected; // its end comes in a later part
    } else {
      this.pasting = undefined;
      const text = collected.slice(0, end);
      const rest = collected.slice(end + PASTE_END.length);
      if (this.chat.locked()) {
        this.chat.typedLocked();
      } else if (pastesAsFile(text)) {
        void this.chat.pasteFile(pastedText(text)).then(
          (path) => {
            const cursor = this.getCursor();
            const line = this.getLines()[cursor.line] ?? "";
            this.insertTextAtCursor(spaced(path, line[cursor.col - 1] ?? "", line[cursor.col] ?? ""));
            this.host.requestRender();
          },
          (error: unknown) => this.chat.pasteFailed(error),
        );
      } else {
        this.edit(`${PASTE_START}${text}${PASTE_END}`);
      }
      if (rest !== "") {
        this.handleInput(rest);
      } else {
        // nothing after the paste
      }
    }
  }

  /** Input as pi-tui's editor takes it, Enter on a command name's completion sending it. */
  private edit(data: string): void {
    const cursor = this.getCursor();
    const field = { lines: this.getLines(), line: cursor.line, col: cursor.col };
    const sends = this.isShowingAutocomplete() && matchesKey(data, "enter") && this.internals.autocompletePrefix.startsWith("/") && inCommandName(field);
    super.handleInput(data);
    if (sends && this.getText().endsWith("\n")) {
      // the command put in, and Enter's new line after it: it is sent instead
      this.setText(this.getText().slice(0, -1));
      this.chat.submit();
    } else {
      // the editor's own
    }
  }

  /** The block's name: commands at a leading `/`, files after an `@`. */
  private blockName(): string {
    const cursor = this.getCursor();
    const before = (this.getText().split("\n")[cursor.line] ?? "").slice(0, cursor.col);
    return /^\/\S*$/.test(before) ? "commands" : /@\S*$/.test(before) ? "files" : "completions";
  }

  /** The scroll offset that keeps `scrollOff` lines around the cursor where the text has them. */
  private keepScrollOff(width: number): void {
    const internals = this.internals;
    // the editor's own layout of this width (its render's: padding no wider than half the field)
    const paddingX = Math.min(internals.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
    const content = Math.max(1, width - paddingX * 2);
    const layout = internals.getVisualLayout(Math.max(1, content - (paddingX > 0 ? 0 : 1)));
    const lines = layout.rows;
    const visible = Math.max(5, Math.floor(this.host.terminal.rows * 0.3));
    const cursor = Math.max(0, internals.findCurrentVisualLine(layout));
    const margin = Math.min(this.chat.scrollOff(), Math.floor((visible - 1) / 2));
    const offset = internals.scrollOffset;
    const wanted = cursor < offset + margin ? cursor - margin : cursor > offset + visible - 1 - margin ? cursor - visible + 1 + margin : offset;
    internals.scrollOffset = Math.max(0, Math.min(wanted, Math.max(0, lines.length - visible)));
  }

  override render(width: number): string[] {
    this.keepScrollOff(width);
    const lines = super.render(width);
    const height = this.internals.renderedAutocompleteHeight;
    if (height === 0) {
      return lines;
    } else {
      const name = ` ${this.blockName()} `;
      const top = this.chat.border(`──${name}${"─".repeat(Math.max(0, width - 2 - name.length))}`);
      const hint = this.chat.dim(cut("↑↓ choose · tab/enter insert · esc close", width));
      return [top, ...lines.slice(lines.length - height), hint, ...lines.slice(0, lines.length - height)];
    }
  }

  /** Rows as drawn here, as pi-tui's editor counts them: its field first, the list under it. */
  override handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const internals = this.internals;
    const height = internals.autocompleteState !== undefined && internals.autocompleteState !== null ? internals.renderedAutocompleteHeight : 0;
    if (height === 0) {
      return super.handleMouse(event);
    } else if (event.y >= 1 && event.y < 1 + height) {
      return super.handleMouse({ ...event, y: event.y - 1 + internals.renderedVisibleLineCount + 2 });
    } else if (event.y < height + 2) {
      return { handled: true, focus: true }; // the block's top line and its keys
    } else {
      return super.handleMouse({ ...event, y: event.y - height - 2 });
    }
  }
}
