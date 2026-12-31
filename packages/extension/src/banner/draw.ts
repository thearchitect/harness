// Banners: a text in the large letters of a figlet font, in a boxes frame or none. One module for
// the operator's `harness banner` (cli/src/banner.ts) and the model's `banner` tool
// (tools/banner.ts). The bundle's own programs draw: figlet the .flf fonts (toilet draws some of
// them otherwise, and fails on one), toilet the .tlf ones, boxes the frames; none is on a PATH.
//
// The fonts: harness's in fonts/ (each with its source and licence beside it in <file>.license),
// toilet's mono9.tlf and mono12.tlf from its own share/figlet (their attribution in fonts/ too). A
// .flf font is named by its file's stem (`compact`, `dosrebel.msdos`), a .tlf one by its whole
// name (`mono9.tlf`). A font always draws the same height: the rows every character leaves blank
// (ansiregular's two bottom ones) are dropped from each band of its rows.

import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { appPath } from "#protocol/app-root.ts";
import type { Manifest } from "../manifest.ts";
import { PRINTABLE_ASCII } from "./compact.ts";

/** harness's banner fonts and their licences (share/harness/fonts in the bundle links here). */
export const BANNER_FONTS_DIR = appPath("packages", "extension", "src", "banner", "fonts");

/** The two sizes: the fonts they stand for. */
export const SIZES = { small: "compact", big: "ansiregular" } as const;

export type Size = keyof typeof SIZES;

/** The bundle's programs and files banners are drawn with. */
export type BannerKit = {
  figlet: string;
  toilet: string;
  boxes: string;
  /** harness's fonts (BANNER_FONTS_DIR). */
  fonts: string;
  /** toilet's own fonts (its share/figlet). */
  toiletFonts: string;
  /** boxes' designs, always this file: never the user's ~/.boxes or $BOXES. */
  boxesConfig: string;
};

export type Font = { name: string; path: string; kind: "flf" | "tlf" };

/** What a banner is: its text, and a size or a font (small when neither), and a frame or none. */
export type BannerSpec = { text: string; size?: string; font?: string; box?: string };

export type Drawing = {
  rows: string[];
  /** Its widest row, in columns. */
  columns: number;
  font: Font;
  /** What it is drawn in, as answers name it: the size, else the font's name. */
  label: string;
};

/** What a banner's lines look like: how many, and the characters they may hold besides spaces. */
export type Shape = { rows: number; chars: ReadonlySet<string> };

/** A font as it draws: the height of its band of rows, the rows always blank, the characters it draws with. */
type Profile = { band: number; dead: ReadonlySet<number>; alphabet: ReadonlySet<string> };

/** boxes' designs: their names (aliases too) and its own listing. */
type Designs = { names: string[]; listing: string };

/** The kit of the bundle the manifest describes, or why there is none. */
export function bannerKitOf(bundle: { manifest: Manifest } | { problem: string }): { kit: BannerKit } | { problem: string } {
  if (!("manifest" in bundle)) {
    return { problem: bundle.problem };
  } else {
    const { bin, banner } = bundle.manifest;
    if (bin.figlet === undefined || bin.toilet === undefined || bin.boxes === undefined || banner === undefined) {
      return { problem: "this harness bundle has no banner programs (figlet, toilet, boxes)" };
    } else {
      return { kit: { figlet: bin.figlet, toilet: bin.toilet, boxes: bin.boxes, fonts: BANNER_FONTS_DIR, toiletFonts: banner.toiletFonts, boxesConfig: banner.boxesConfig } };
    }
  }
}

/** The fonts, the designs and the drawings of one kit; what it measures once is kept. */
export class Banners {
  readonly kit: BannerKit;
  private readonly profiles = new Map<string, Promise<Profile>>();
  private readonly frames = new Map<string, Promise<Shape>>();
  private designList: Promise<Designs> | undefined;

  constructor(kit: BannerKit) {
    this.kit = kit;
  }

  /** Every font: the two sizes' first, then by name. */
  fonts(): Font[] {
    const files = readdirSync(this.kit.fonts);
    const flf = files.filter((file) => file.endsWith(".flf")).map((file): Font => ({ name: file.slice(0, -".flf".length), path: join(this.kit.fonts, file), kind: "flf" }));
    // toilet's own fonts: those whose attribution harness ships
    const tlf = files
      .filter((file) => file.endsWith(".tlf.license"))
      .map((file): Font => {
        const name = file.slice(0, -".license".length);
        return { name, path: join(this.kit.toiletFonts, name), kind: "tlf" };
      });
    const standard: string[] = Object.values(SIZES);
    const rank = (font: Font): number => (standard.includes(font.name) ? standard.indexOf(font.name) : standard.length);
    return [...flf, ...tlf].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }

  /** The font a spec names: its size's, its font, or small's; else why not. */
  fontOf(spec: Pick<BannerSpec, "size" | "font">): Font {
    const fonts = this.fonts();
    let name: string;
    if (spec.size !== undefined && spec.font !== undefined) {
      throw new Error("a size and a font are not given together: one of them");
    } else if (spec.size !== undefined) {
      if (spec.size in SIZES) {
        name = SIZES[spec.size as Size];
      } else {
        throw new Error(`no size ${spec.size}: one of ${Object.keys(SIZES).join(", ")}`);
      }
    } else if (spec.font !== undefined) {
      name = spec.font;
    } else {
      name = SIZES.small;
    }
    const font = fonts.find((candidate) => candidate.name === name);
    if (font === undefined) {
      throw new Error(`no font ${name}: one of ${fonts.map((candidate) => candidate.name).join(", ")}`);
    } else {
      return font;
    }
  }

  /** boxes' designs. */
  designs(): Promise<Designs> {
    this.designList ??= run(this.kit.boxes, [...this.boxesArgs(), "-q", "(all)"], "").then((listing) => ({
      names: rowsOf(listing)
        .map((line) => line.replace(/ \(alias\)$/, "").trim())
        .filter((name) => name !== ""),
      listing,
    }));
    return this.designList;
  }

  /** A design by its name, or why not. */
  async checkDesign(box: string): Promise<void> {
    const { names } = await this.designs();
    if (names.includes(box)) {
      return;
    } else {
      throw new Error(`no frame ${box}: one of ${names.join(", ")}`);
    }
  }

  /** The banner of a spec: its rows wrapped at `width` columns (each band of the font's rows), framed when it says. */
  async draw(spec: BannerSpec, width: number): Promise<Drawing> {
    const font = this.fontOf(spec);
    if (spec.box !== undefined) {
      await this.checkDesign(spec.box);
    } else {
      // no frame
    }
    const profile = await this.profile(font);
    const drawn = liveRows(await this.drawRaw(font, spec.text, width), profile);
    const rows = spec.box === undefined ? drawn : rowsOf(await run(this.kit.boxes, [...this.boxesArgs(), "-d", spec.box], `${drawn.join("\n")}\n`)).map(trimEnd);
    return { rows, columns: Math.max(0, ...rows.map(columnsOf)), font, label: spec.size ?? spec.font ?? "small" };
  }

  /**
   * The shapes a banner of this spec may have on a file's lines, the likeliest first: in the
   * spec's frame (or none), then in none, then in every other frame — the lines of a banner whose
   * source line has since been given another frame are found too. Its font's height is one band.
   * Measured as they are asked for: the usual banner costs one frame's measure, if any.
   */
  async *shapes(spec: BannerSpec): AsyncGenerator<Shape> {
    const font = this.fontOf(spec);
    const profile = await this.profile(font);
    const height = profile.band - profile.dead.size;
    const framed = async (box: string): Promise<Shape> => {
      const frame = await this.frame(box, height);
      return { rows: frame.rows, chars: new Set([...profile.alphabet, ...frame.chars]) };
    };
    if (spec.box !== undefined) {
      yield await framed(spec.box);
    } else {
      // its own shape is the bare one, next
    }
    yield { rows: height, chars: profile.alphabet };
    for (const name of (await this.designs()).names) {
      if (name !== spec.box) {
        yield await framed(name);
      } else {
        // its own, given first
      }
    }
  }

  /**
   * boxes' own arguments: its designs, and the text's encoding named. Without it boxes takes the
   * locale's, and where there is none (a service, a build's sandbox) it writes every byte of a
   * font's block characters as `?`; figlet and toilet copy the fonts' bytes whatever the locale.
   */
  private boxesArgs(): string[] {
    return ["-f", this.kit.boxesConfig, "-n", "UTF-8"];
  }

  /** A frame's lines around `rows` rows: how many, and its characters. */
  private frame(box: string, rows: number): Promise<Shape> {
    const key = `${box}\n${rows}`;
    let frame = this.frames.get(key);
    if (frame === undefined) {
      frame = run(this.kit.boxes, [...this.boxesArgs(), "-d", box], `${Array<string>(rows).fill("x").join("\n")}\n`).then((output) => {
        const lines = rowsOf(output);
        return { rows: lines.length, chars: new Set([...lines.join("")].filter((char) => char !== " ")) };
      });
      this.frames.set(key, frame);
    } else {
      // measured already
    }
    return frame;
  }

  /** A font's measure, from its drawing of every printable character on one band. */
  private profile(font: Font): Promise<Profile> {
    let profile = this.profiles.get(font.path);
    if (profile === undefined) {
      profile = this.drawRaw(font, PRINTABLE_ASCII.join(""), 100_000).then((rows) => {
        const dead = new Set(rows.flatMap((row, index) => (row.trim() === "" ? [index] : [])));
        return { band: rows.length, dead, alphabet: new Set([...rows.join("")].filter((char) => char !== " ")) };
      });
      this.profiles.set(font.path, profile);
    } else {
      // measured already
    }
    return profile;
  }

  /** The program's rows of a text, as it prints them. */
  private async drawRaw(font: Font, text: string, width: number): Promise<string[]> {
    switch (font.kind) {
      case "flf":
        return rowsOf(await run(this.kit.figlet, ["-f", font.path, "-w", String(width)], `${text}\n`));
      case "tlf":
        return rowsOf(await run(this.kit.toilet, ["-E", "utf8", "-d", this.kit.toiletFonts, "-f", font.name, "-w", String(width)], `${text}\n`));
      default:
        throw new Error(`unknown kind of font: ${String(font.kind satisfies never)}`);
    }
  }
}

/** A row's width in columns (every character a font or frame draws with takes one). */
export function columnsOf(row: string): number {
  return [...row].length;
}

/** The rows of a program's output, without the end of its last line. */
function rowsOf(output: string): string[] {
  const rows = output.split("\n");
  return rows.at(-1) === "" ? rows.slice(0, -1) : rows;
}

function trimEnd(row: string): string {
  return row.replace(/\s+$/, "");
}

/** The rows of every band but the font's dead ones, trimmed at their ends. */
function liveRows(rows: readonly string[], profile: Profile): string[] {
  return rows.filter((_, index) => !profile.dead.has(index % profile.band)).map(trimEnd);
}

/** Runs a program of the bundle with its input on stdin: its stdout, or its failure with its stderr. */
function run(command: string, args: readonly string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString("utf8"));
      } else {
        reject(new Error(`${basename(command)} failed (${String(code)}): ${Buffer.concat(stderr).toString("utf8").trim()}`));
      }
    });
    child.stdin.end(input);
  });
}
