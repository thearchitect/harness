// A tool's row of the transcript: pi's, its result's images drawn by harness in a kitty terminal
// (images.ts) where pi would draw them — after its content, each after a blank line. pi gets the
// result without its images, so it never transcodes one on the window's thread (it would, at every
// new row, for every image not PNG). Elsewhere (iTerm2, no images, images off) the row is pi's whole:
// iTerm2 takes any image as it is, and pi's text for an image decodes nothing.

import { ToolExecutionComponent, type ToolDefinition, type ToolExecutionOptions, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { getCapabilities, type TUI } from "@earendil-works/pi-tui";
import type { ResultImage, TranscriptImages } from "./images.ts";

/** A result as pi's row takes it. */
type Result = Parameters<ToolExecutionComponent["updateResult"]>[0];

// its own fields' names are none of pi's (its private ones are the same object's)
export class ToolRow extends ToolExecutionComponent {
  private readonly rowImages: TranscriptImages;
  /** Its images' keys start with it: `<store>/<call>`. */
  private readonly rowPlace: string;
  private readonly rowShowsImages: boolean;
  private readonly rowImageCells: number;
  /** The result's images harness draws. */
  private rowShown: ResultImage[] = [];

  constructor(
    name: string,
    id: string,
    args: unknown,
    options: ToolExecutionOptions,
    definition: ToolRenderers | ToolDefinition | undefined,
    tui: TUI,
    cwd: string,
    images: { images: TranscriptImages; place: string },
  ) {
    super(name, id, args, options, definition as never, tui, cwd);
    this.rowImages = images.images;
    this.rowPlace = images.place;
    this.rowShowsImages = options.showImages ?? true;
    this.rowImageCells = options.imageWidthCells ?? 60;
  }

  override updateResult(result: Result, isPartial = false): void {
    if (getCapabilities().images === "kitty" && this.rowShowsImages) {
      const shown: ResultImage[] = [];
      for (const block of result.content) {
        if (block.type === "image" && typeof block.data === "string" && block.data !== "" && typeof block.mimeType === "string") {
          shown.push({ key: `${this.rowPlace}/${shown.length}`, data: block.data, mimeType: block.mimeType });
        } else {
          // text, or an image pi would not draw either
        }
      }
      this.rowShown = shown;
      super.updateResult({ ...result, content: result.content.filter((block) => block.type !== "image") }, isPartial);
    } else {
      this.rowShown = [];
      super.updateResult(result, isPartial);
    }
  }

  override render(width: number): readonly string[] {
    const own = super.render(width);
    if (this.rowShown.length === 0) {
      return own;
    } else {
      // a new array: pi's lines are its cache
      const lines: string[] = [];
      for (const line of own) {
        lines.push(line);
      }
      for (const image of this.rowShown) {
        lines.push("");
        for (const line of this.rowImages.lines(image, width, this.rowImageCells)) {
          lines.push(line);
        }
      }
      return lines;
    }
  }
}
