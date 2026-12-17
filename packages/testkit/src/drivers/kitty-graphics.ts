// The kitty graphics protocol as the virtual terminal keeps it (https://sw.kovidgoyal.net/kitty/graphics-protocol/):
// images transmitted (`a=t`, `a=T`, chunked with `m=1`), placements made at the cursor (`a=T`,
// `a=p`; the same image and placement id replaces the earlier one), deleted (`a=d`: `a`/`A` all,
// `i`/`I` by id; the capital frees the image's data), moved with the text when the screen scrolls,
// cleared with the screen. A placement of an image whose data is gone is refused (`ENOENT`), as
// kitty refuses it. A virtual placement (`a=p,U=1`, or `a=T` with `U=1`) has no place: Unicode
// placeholder cells show it (terminal.ts reads them); only `d=i`/`d=I` (and the image's new data)
// delete it, never `d=a`/`d=A` or a clear. No pixels: where each placement is, its size in cells and
// its source rectangle.

/** A placement on the screen: the cell its top-left corner is at, its size in cells, the image's rows it shows. */
export type KittyPlacement = {
  image: number;
  placement: number;
  row: number;
  column: number;
  /** Its size in cells (`r`, `c`); undefined: the image's own. */
  rows: number | undefined;
  columns: number | undefined;
  /** Its source rectangle's top and height in pixels (`y`, `h`); undefined: the whole image. */
  y: number | undefined;
  height: number | undefined;
};

/** A command the terminal refused, as its error answer says it. */
export type KittyRefusal = { image: number; error: string };

type Controls = Map<string, string>;

function parse(text: string): Controls {
  const controls: Controls = new Map();
  for (const pair of text.split(",")) {
    const [key, value] = pair.split("=", 2);
    if (key !== undefined && key !== "" && value !== undefined) {
      controls.set(key, value);
    } else {
      // an empty or broken pair: ignored, as kitty ignores it
    }
  }
  return controls;
}

function number(controls: Controls, key: string): number | undefined {
  const value = controls.get(key);
  return value !== undefined ? Number(value) : undefined;
}

export class KittyGraphics {
  /** The images whose data the terminal holds, by id. */
  readonly images = new Set<number>();
  placements: KittyPlacement[] = [];
  /** The virtual placements, by image id: the size in cells placeholder cells number into. */
  readonly virtual = new Map<number, { rows: number; columns: number }>();
  readonly refusals: KittyRefusal[] = [];
  /** Every command, in order: what a test reads to know what was asked (deletions included). */
  readonly commands: { action: string; image: number; delete?: string; row: number; controls: string }[] = [];
  /** The first command of a chunked transmission, until its last chunk (`m=0`). */
  private chunked: Controls | undefined;

  /** Where the last placement moves the cursor (without `C=1`: right by its columns, down by its rows). */
  moved: { rows: number; columns: number } | undefined;

  /**
   * One APC `_G` command (its controls and payload) with the cursor where it came; returns the
   * answer to send back, if any (`q=1` hides an OK, `q=2` every answer). `moved` says where a
   * placement it made takes the cursor.
   */
  handle(command: string, cursor: { row: number; column: number }): string | undefined {
    this.moved = undefined;
    const semicolon = command.indexOf(";");
    const own = parse(semicolon >= 0 ? command.slice(0, semicolon) : command);
    if (this.chunked !== undefined) {
      // a later chunk: the first one's controls stand; the last one completes it
      const first = this.chunked;
      if (own.get("m") === "1") {
        return undefined;
      } else {
        this.chunked = undefined;
        return this.act(first, cursor);
      }
    } else if (own.get("m") === "1") {
      this.chunked = own;
      return undefined;
    } else {
      return this.act(own, cursor);
    }
  }

  /** The screen scrolled up `lines` lines: placements go with the text; those wholly above it are gone. */
  scroll(lines: number): void {
    this.placements = this.placements.map((placement) => ({ ...placement, row: placement.row - lines })).filter((placement) => placement.row + (placement.rows ?? 1) > 0);
  }

  /** The screen cleared (`CSI 2J`, a reset): its placements go, the images' data stays. */
  clear(): void {
    this.placements = [];
  }

  private act(controls: Controls, cursor: { row: number; column: number }): string | undefined {
    const action = controls.get("a") ?? "t";
    const image = number(controls, "i") ?? 0;
    const quiet = number(controls, "q") ?? 0;
    const said = { row: cursor.row, controls: [...controls].filter(([key]) => key !== "m").map(([key, value]) => `${key}=${value}`).join(",") };
    switch (action) {
      case "t":
      case "T": {
        // new data for an id: the image and its placements before are gone (the spec's note)
        this.placements = this.placements.filter((placement) => placement.image !== image || image === 0);
        this.virtual.delete(image);
        this.images.add(image);
        this.commands.push({ action, image, ...said });
        if (action === "T") {
          this.place(controls, image, cursor);
        } else {
          // transmitted only
        }
        return quiet >= 1 || image === 0 ? undefined : `\x1b_Gi=${image};OK\x1b\\`;
      }
      case "p": {
        this.commands.push({ action, image, ...said });
        if (this.images.has(image) && controls.get("U") === "1") {
          this.virtual.set(image, { rows: number(controls, "r") ?? 1, columns: number(controls, "c") ?? 1 });
          return quiet >= 1 ? undefined : `\x1b_Gi=${image};OK\x1b\\`;
        } else if (this.images.has(image)) {
          this.place(controls, image, cursor);
          return quiet >= 1 ? undefined : `\x1b_Gi=${image};OK\x1b\\`;
        } else {
          this.refusals.push({ image, error: "ENOENT" });
          return quiet >= 2 ? undefined : `\x1b_Gi=${image};ENOENT:image not found\x1b\\`;
        }
      }
      case "d": {
        const what = controls.get("d") ?? "a";
        this.commands.push({ action, image, delete: what, ...said });
        const placement = number(controls, "p");
        if (what === "a" || what === "A") {
          this.placements = [];
          if (what === "A") {
            this.images.clear();
          } else {
            // the data stays
          }
        } else if (what === "i" || what === "I") {
          this.placements = this.placements.filter((candidate) => candidate.image !== image || (placement !== undefined && candidate.placement !== placement));
          this.virtual.delete(image);
          if (what === "I") {
            this.images.delete(image);
          } else {
            // the data stays
          }
        } else {
          // the other kinds of deletion (by cell, column, row, z-index): not used by pi-tui, kept as they are
        }
        return undefined;
      }
      case "q":
        this.commands.push({ action, image, ...said });
        return quiet >= 1 ? undefined : `\x1b_Gi=${image};OK\x1b\\`;
      default:
        // frames and animation: not used by pi-tui
        this.commands.push({ action, image, ...said });
        return undefined;
    }
  }

  private place(controls: Controls, image: number, cursor: { row: number; column: number }): void {
    const placement = number(controls, "p") ?? 0;
    const made: KittyPlacement = {
      image,
      placement,
      row: cursor.row,
      column: cursor.column,
      rows: number(controls, "r"),
      columns: number(controls, "c"),
      y: number(controls, "y"),
      height: number(controls, "h"),
    };
    // the same image and placement id: this one replaces the earlier one (an id of 0 never does)
    this.placements = [...this.placements.filter((candidate) => image === 0 || placement === 0 || candidate.image !== image || candidate.placement !== placement), made];
    this.moved = controls.get("C") === "1" ? undefined : { rows: made.rows ?? 1, columns: made.columns ?? 1 };
  }
}
