// `harness banner`: a text in the large letters of a figlet font on stdout, by the same drawing as
// the model's `banner` tool (extension/src/banner/draw.ts):
//
//   harness banner <text> [--size small|big | --font <name>] [--box <design>] [--comment '<prefix>'] [--width N]
//   harness banner --fonts | --boxes
//
// --width wraps the text's words onto further bands of the font's rows (80 columns by default, as
// figlet); --comment puts its prefix before every line, frame included.

import { parseArgs } from "node:util";
import { Banners, bannerKitOf, SIZES } from "#extension/banner/draw.ts";
import { readManifest } from "#extension/manifest.ts";

const DEFAULT_WIDTH = 80;

/** The kit's banners, or why there are none (outside the bundle). */
export function bundleBanners(env: NodeJS.ProcessEnv = process.env): Banners {
  const bundle = bannerKitOf(readManifest(env));
  if ("problem" in bundle) {
    throw new Error(`banners cannot be drawn: ${bundle.problem}`);
  } else {
    return new Banners(bundle.kit);
  }
}

/** The command's output for its arguments; a usage error is thrown. */
export async function bannerOutput(args: readonly string[], banners: Banners): Promise<string> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      size: { type: "string" },
      font: { type: "string" },
      box: { type: "string" },
      comment: { type: "string" },
      width: { type: "string" },
      fonts: { type: "boolean", default: false },
      boxes: { type: "boolean", default: false },
    },
  });
  const text = positionals.join(" ");
  if (values.fonts) {
    return await fontsListing(banners);
  } else if (values.boxes) {
    return (await banners.designs()).listing;
  } else if (text === "") {
    throw new Error("usage: harness banner <text> [--size small|big | --font <name>] [--box <design>] [--comment '<prefix>'] [--width N] | --fonts | --boxes");
  } else {
    const width = values.width === undefined ? DEFAULT_WIDTH : Number(values.width);
    if (!Number.isInteger(width) || width < 1) {
      throw new Error(`--width ${values.width ?? ""}: a whole number of columns from 1`);
    } else {
      const drawing = await banners.draw({ text, ...(values.size !== undefined ? { size: values.size } : {}), ...(values.font !== undefined ? { font: values.font } : {}), ...(values.box !== undefined ? { box: values.box } : {}) }, width);
      const prefix = values.comment ?? "";
      return `${drawing.rows.map((row) => `${prefix}${row}`.replace(/\s+$/, "")).join("\n")}\n`;
    }
  }
}

/** Every font: its name, its size where it is one, its height, then its name drawn in it. */
async function fontsListing(banners: Banners): Promise<string> {
  const parts: string[] = [];
  for (const font of banners.fonts()) {
    const drawing = await banners.draw({ text: font.name, font: font.name }, 10_000);
    const size = Object.entries(SIZES).find(([, name]) => name === font.name)?.[0];
    parts.push(`${font.name}${size !== undefined ? ` (${size})` : ""} · ${drawing.rows.length} rows\n${drawing.rows.join("\n")}\n`);
  }
  return parts.join("\n");
}

export async function bannerCommand(args: readonly string[]): Promise<void> {
  process.stdout.write(await bannerOutput(args, bundleBanners()));
}
