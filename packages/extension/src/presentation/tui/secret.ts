// The `secret` interaction in the TUI, in the editor's place: what the secret is, what for, where to
// get it and where it is kept; a masked field for the value; then, as a gate's, options on the left
// (Save / No (why?) / Stop) and a multiline comment on the right. Save sends the value with the
// comment; No needs a comment and sends no value (the model sees the comment); Stop ends the run.
// The value is checked here (secretValueProblem) before it leaves the client; the agent checks it
// again. Its own component: a gate's words, keys and parts, not its code.
//
// Keys — value: typing, Enter saves, Tab/Esc → options.
// Options: ↑/↓ choose, Enter submit, Tab or typing → comment, Esc = Stop.
// Comment: Enter newline, ctrl+enter submit, Tab/Esc → options.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { Editor, getKeybindings, Key, matchesKey, truncateToWidth, wrapTextWithAnsi, type Component, type Focusable, type TUI } from "@earendil-works/pi-tui";
import { secretValueProblem, type SecretAnswer, type SecretPayload } from "#protocol/interactions.ts";
import { cut } from "./cut.ts";
import { padLine, printableChar, selectListTheme } from "./gate.ts";
import { LineField } from "./line-field.ts";

const MIN_EDITOR_WIDTH = 34;
const LEFT_WIDTH = 24;

type Option = "save" | "no" | "stop";
const OPTIONS: readonly { option: Option; label: string }[] = [
  { option: "save", label: "Save" },
  { option: "no", label: "No (why?)" },
  { option: "stop", label: "Stop" },
];

type Zone = "value" | "options" | "comment";

export class SecretDialog implements Component, Focusable {
  /** The value never drawn: one bullet per character, the cursor among them. */
  private readonly input = new LineField({ prompt: "> ", mask: "•" });
  private readonly comment: Editor;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly payload: SecretPayload;
  private readonly done: (answer: SecretAnswer) => void;
  private zone: Zone = "value";
  private selected = 0;
  private problem: string | undefined;
  private focusedState = false;

  constructor(tui: TUI, theme: Theme, payload: SecretPayload, done: (answer: SecretAnswer) => void) {
    this.tui = tui;
    this.theme = theme;
    this.payload = payload;
    this.done = done;
    this.comment = new Editor(tui, { borderColor: (s) => theme.fg(this.zone === "comment" ? "accent" : "borderMuted", s), selectList: selectListTheme(theme) }, { paddingX: 1 });
    this.comment.disableSubmit = true;
    this.input.onSubmit = () => {
      this.selected = 0;
      this.submit();
    };
    this.input.onEscape = () => this.setZone("options");
  }

  get focused(): boolean {
    return this.focusedState;
  }

  set focused(value: boolean) {
    this.focusedState = value;
    this.input.focused = value && this.zone === "value";
    this.comment.focused = value && this.zone === "comment";
  }

  invalidate(): void {
    this.input.invalidate();
    this.comment.invalidate();
  }

  private setZone(zone: Zone): void {
    this.zone = zone;
    this.input.focused = zone === "value" && this.focusedState;
    this.comment.focused = zone === "comment" && this.focusedState;
    this.tui.requestRender();
  }

  private submit(): void {
    const option = OPTIONS[this.selected]?.option ?? "save";
    const comment = this.comment.getText().trim();
    const commented = comment !== "" ? { comment } : {};
    switch (option) {
      case "save": {
        const problem = secretValueProblem(this.input.value);
        if (problem !== undefined) {
          this.problem = problem;
          this.setZone("value");
        } else {
          this.done({ value: this.input.value, ...commented });
        }
        break;
      }
      case "no":
        if (comment === "") {
          this.problem = "No (why?) requires a comment — say why, or what to do instead";
          this.setZone("comment");
        } else {
          this.done({ cancelled: true, comment });
        }
        break;
      case "stop":
        this.done({ cancelled: true, stop: true, ...commented });
        break;
      default:
        throw new Error(`unknown option: ${JSON.stringify(option satisfies never)}`);
    }
  }

  handleInput(data: string): void {
    const keys = getKeybindings();
    this.problem = undefined;
    if (this.zone === "value") {
      if (matchesKey(data, Key.tab) || matchesKey(data, Key.shift("tab"))) {
        this.setZone("options");
      } else {
        this.input.handleInput(data);
        this.tui.requestRender();
      }
    } else if (this.zone === "comment") {
      if (matchesKey(data, Key.ctrl("enter"))) {
        this.submit();
      } else if (matchesKey(data, Key.escape) || matchesKey(data, Key.tab) || matchesKey(data, Key.shift("tab"))) {
        this.setZone("options");
      } else if (keys.matches(data, "tui.input.submit")) {
        this.comment.insertTextAtCursor("\n");
        this.tui.requestRender();
      } else {
        this.comment.handleInput(data);
        this.tui.requestRender();
      }
    } else if (keys.matches(data, "tui.select.up")) {
      this.selected = Math.max(0, this.selected - 1);
      this.tui.requestRender();
    } else if (keys.matches(data, "tui.select.down")) {
      this.selected = Math.min(OPTIONS.length - 1, this.selected + 1);
      this.tui.requestRender();
    } else if (keys.matches(data, "tui.select.confirm")) {
      this.submit();
    } else if (keys.matches(data, "tui.select.cancel")) {
      this.done({ cancelled: true, stop: true, ...(this.comment.getText().trim() !== "" ? { comment: this.comment.getText().trim() } : {}) });
    } else if (matchesKey(data, Key.tab) || matchesKey(data, Key.shift("tab"))) {
      this.setZone("comment");
    } else if (printableChar(data) !== undefined) {
      this.setZone("comment");
      this.comment.handleInput(data);
      this.tui.requestRender();
    } else {
      // a key the options zone does not use
    }
  }

  private optionRow(index: number, width: number): string {
    const option = OPTIONS[index];
    const selected = index === this.selected;
    const line = `${selected ? "●" : "○"} ${option?.label ?? ""}`;
    const styled =
      this.zone !== "options"
        ? this.theme.fg(selected ? "accent" : "muted", line)
        : selected
          ? this.theme.fg("accent", this.theme.bold(line))
          : this.theme.fg("text", line);
    return truncateToWidth(styled, width, "", true);
  }

  private described(label: string, text: string, width: number): string[] {
    return wrapTextWithAnsi(`${this.theme.fg("muted", `${label}:`)} ${text}`, width);
  }

  render(width: number): string[] {
    // the frame's lines and the title (the secret's name) are the dialogs' frame's; no side padding
    const theme = this.theme;
    const lines: string[] = [
      ...this.described("What", this.payload.what, width),
      ...this.described("For", this.payload.purpose, width),
      ...this.described("Where to get it", this.payload.source, width),
      ...this.described("Kept", this.payload.kept, width),
      ...wrapTextWithAnsi(theme.fg("dim", `Bash commands get it as $${this.payload.name}; tool results show it masked; the agent never sees it.`), width),
      ...(this.payload.replaces ? [theme.fg("warning", `Replaces the value of $${this.payload.name} given earlier.`)] : []),
      "",
      ...this.input.render(width),
      "",
    ];

    const split = width >= LEFT_WIDTH + 1 + MIN_EDITOR_WIDTH;
    const rightWidth = split ? width - LEFT_WIDTH - 1 : width;
    const editorLines = this.comment.render(rightWidth).map((line) => padLine(line, rightWidth));
    if (split) {
      const rows = Math.max(OPTIONS.length, editorLines.length);
      for (let row = 0; row < rows; row++) {
        const left = row < OPTIONS.length ? this.optionRow(row, LEFT_WIDTH) : " ".repeat(LEFT_WIDTH);
        lines.push(`${left} ${editorLines[row] ?? " ".repeat(rightWidth)}`);
      }
    } else {
      for (let row = 0; row < OPTIONS.length; row++) {
        lines.push(this.optionRow(row, width));
      }
      lines.push("", ...editorLines);
    }

    lines.push("");
    const target = OPTIONS[this.selected]?.label ?? "";
    const hint =
      this.zone === "value"
        ? "enter save · tab/esc → options"
        : this.zone === "comment"
          ? `submit: ${target} · enter newline · ctrl+enter submit · tab/esc → options`
          : "↑/↓ choose · enter submit · tab → comment · esc = Stop";
    const zone = theme.fg("accent", `▸ ${this.zone}`);
    lines.push(`${zone} ${this.problem !== undefined ? theme.fg("warning", this.problem) : theme.fg("dim", hint)}`);
    return lines.map((line) => cut(line, width));
  }
}
