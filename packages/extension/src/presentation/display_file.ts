// display_file's rows: pure functions of the call's arguments and the result's details.

import { getMarkdownTheme, highlightCode, type Theme, type ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import { Container, Image, Markdown, Text, type Component } from "@earendil-works/pi-tui";
import { DETAIL_TYPES, entryValue, shownFileOf, type ShownCard, type ShownFile } from "#protocol/documents/entries.ts";
import { formatSize } from "#protocol/file-types.ts";

/**
 * What the renderer shows; stored with the result, never sent to the model. `file`: the file on the
 * hub, as it was when shown (format 2; none in format 1): what a client's actions take.
 */
export type DisplayDetails =
  | {
      kind: "file";
      path: string;
      file: ShownFile;
    }
  | {
      kind: "text";
      path: string;
      text: string;
      language: string | undefined;
      markdown: boolean;
      firstLine: number;
      lastLine: number;
      totalLines: number;
      file?: ShownFile;
    }
  | {
      kind: "image";
      path: string;
      data: string;
      mimeType: string;
      width: number;
      height: number;
      originalWidth: number;
      originalHeight: number;
      file?: ShownFile;
    };

/** Its call's arguments: `first_line` and `last_line`, or `offset` and `limit` in a call of an earlier harness (its journal's). */
type DisplayArgs = { path?: string; first_line?: number; last_line?: number; offset?: number; limit?: number };

/** The lines a call asks for, as its row names them: `:12-40`, `:12-`, `:-40`; a call of an earlier harness `:12+30`. */
function callRange(args: DisplayArgs): string {
  if (args.first_line !== undefined || args.last_line !== undefined) {
    return `:${args.first_line ?? ""}-${args.last_line ?? ""}`;
  } else if (args.offset !== undefined || args.limit !== undefined) {
    return `:${args.offset ?? 1}${args.limit !== undefined ? `+${args.limit}` : ""}`;
  } else {
    return ""; // the whole file
  }
}

type ResultLike = { content: { type: string; text?: string }[]; details?: unknown };

/** Image width in cells, as the operator's client settings say. */
const IMAGE_WIDTH_CELLS = 60;

/** A file shown as a card: its name, size and type, its path on the hub (an older send_file's comment above them). */
export function fileCard(card: ShownCard, theme: Theme): Component {
  const container = new Container();
  if (card.comment !== undefined) {
    container.addChild(new Text(theme.fg("toolOutput", card.comment), 0, 0));
  } else {
    // display_file's card: the file alone
  }
  const size = card.file.size > 0 || card.file.modified !== undefined ? ` · ${formatSize(card.file.size)}` : "";
  container.addChild(new Text(`${theme.fg("toolOutput", card.file.name)}${theme.fg("muted", `${size} · ${card.file.type}`)}`, 0, 0));
  container.addChild(new Text(theme.fg("dim", card.file.path), 0, 0));
  return container;
}

/** An older send_file's rows (the tool is gone; its results in journals): its path, then its card. */
export const sendFileRenderers = {
  renderCall(args: { path?: string }, theme: Theme): Component {
    return new Text(`${theme.fg("toolTitle", theme.bold("send_file "))}${theme.fg("accent", args.path ?? "")}`, 0, 0);
  },

  renderResult(result: ResultLike & { isError?: boolean }, _options: ToolRenderResultOptions, theme: Theme, context: { isError: boolean }): Component {
    const card = shownFileOf("send_file", result.details, context.isError);
    if (card === undefined) {
      const text = result.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
      return new Text(theme.fg(context.isError ? "error" : "toolOutput", text), 0, 0);
    } else {
      return fileCard(card, theme);
    }
  },
};

export const displayFileRenderers = {
  renderCall(args: DisplayArgs, theme: Theme): Component {
    return new Text(`${theme.fg("toolTitle", theme.bold("display_file "))}${theme.fg("accent", `${args.path ?? ""}${callRange(args)}`)}`, 0, 0);
  },

  // Always shown whole: showing the file is the point of the call.
  renderResult(result: ResultLike, _options: ToolRenderResultOptions, theme: Theme, context: { isError: boolean; showImages: boolean }): Component {
    // read through its format (protocol/documents/entries.ts): one this client does not read shows as text
    const details = entryValue<typeof DETAIL_TYPES.displayFile.schema, DisplayDetails>(DETAIL_TYPES.displayFile, result.details);
    if (details === undefined) {
      const text = result.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
      return new Text(theme.fg(context.isError ? "error" : "toolOutput", text), 0, 0);
    } else {
      const kind = details.kind;
      switch (kind) {
        case "file":
          return fileCard({ kind: "file", file: details.file }, theme);
        case "text": {
          const container = new Container();
          if (details.markdown) {
            container.addChild(new Markdown(details.text, 0, 0, getMarkdownTheme()));
          } else if (details.language !== undefined) {
            container.addChild(new Text(highlightCode(details.text, details.language).join("\n"), 0, 0));
          } else {
            container.addChild(new Text(theme.fg("toolOutput", details.text), 0, 0));
          }
          if (details.totalLines === 0) {
            container.addChild(new Text(theme.fg("dim", "(empty file)"), 0, 0));
          } else if (details.firstLine > 1 || details.lastLine < details.totalLines) {
            container.addChild(new Text(theme.fg("dim", `lines ${details.firstLine}-${details.lastLine} of ${details.totalLines}`), 0, 0));
          } else {
            // the whole file is shown
          }
          return container;
        }
        case "image":
          if (context.showImages) {
            return new Image(details.data, details.mimeType, { fallbackColor: (text) => theme.fg("toolOutput", text) }, { maxWidthCells: IMAGE_WIDTH_CELLS });
          } else {
            return new Text(theme.fg("dim", `[image ${details.originalWidth}×${details.originalHeight} ${details.path}: this client does not show images]`), 0, 0);
          }
        default:
          throw new Error(`unknown display kind: ${String(kind satisfies never)}`);
      }
    }
  },
};
