// What a transcript image shows until its PNG is ready (images.ts): Windows 98's sunken frame of a
// field on a transparent ground, the "picture not loaded yet" icon raised in its top-left corner, as
// Internet Explorer drew an image still coming. Drawn at the image's own size in pixels, so that the
// terminal scales it into the same cells; byte for byte the reference drawing of the plan
// (tests/fixtures/image-placeholder/), on the images' thread (image-worker.ts).

import { crc32, deflateSync } from "node:zlib";

type Rgb = readonly [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const LIGHT: Rgb = [223, 223, 223];
const GREY: Rgb = [128, 128, 128];
const BLACK: Rgb = [0, 0, 0];
const FACE: Rgb = [192, 192, 192];
const NAVY: Rgb = [0, 0, 128];
const GREEN: Rgb = [0, 128, 0];
const YELLOW: Rgb = [255, 255, 0];
const SKY: Rgb = [0, 255, 255];

/** The icon, 16 px wide: a little framed picture (sky, sun, hill). */
const ICON = [
  "################",
  "#ssssssssssssss#",
  "#ssssssssssyyss#",
  "#sssssssssyyyys#",
  "#sssssssssyyyys#",
  "#ssssssssssyyss#",
  "#ssssssssssssss#",
  "#sssssggsssssss#",
  "#ssssggggssssss#",
  "#sssggggggsssss#",
  "#ssggggggggssgs#",
  "#sggggggggggggg#",
  "#gggggggggggggg#",
  "#gggggggggggggg#",
  "################",
];
const ICON_COLORS: Record<string, Rgb> = { "#": NAVY, s: SKY, y: YELLOW, g: GREEN };

/** The icon's place inside the frame. */
const ICON_X = 7;
const ICON_Y = 7;

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

/** The placeholder of an image of `width`×`height` pixels, as a PNG. */
export function placeholderPng(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 4); // transparent

  const set = (x: number, y: number, [r, g, b]: Rgb): void => {
    if (x >= 0 && y >= 0 && x < width && y < height) {
      const at = (y * width + x) * 4;
      pixels[at] = r;
      pixels[at + 1] = g;
      pixels[at + 2] = b;
      pixels[at + 3] = 255;
    } else {
      // outside
    }
  };

  // the sunken frame: outer grey and white, inner black and light (a field's border)
  const sunken = (x0: number, y0: number, x1: number, y1: number): void => {
    for (let x = x0; x <= x1; x += 1) {
      set(x, y0, GREY);
      set(x, y1, WHITE);
      set(x, y0 + 1, BLACK);
      set(x, y1 - 1, LIGHT);
    }
    for (let y = y0; y <= y1; y += 1) {
      set(x0, y, GREY);
      set(x1, y, WHITE);
      set(x0 + 1, y, BLACK);
      set(x1 - 1, y, LIGHT);
    }
    set(x1, y0, WHITE);
    set(x0, y1, WHITE);
    set(x1 - 1, y0 + 1, LIGHT);
    set(x0 + 1, y1 - 1, LIGHT);
  };

  // the raised frame of the icon (a button's)
  const raised = (x0: number, y0: number, x1: number, y1: number): void => {
    for (let x = x0; x <= x1; x += 1) {
      set(x, y0, WHITE);
      set(x, y1, BLACK);
      set(x, y1 - 1, GREY);
    }
    for (let y = y0; y <= y1; y += 1) {
      set(x0, y, WHITE);
      set(x1, y, BLACK);
      set(x1 - 1, y, GREY);
    }
  };

  sunken(0, 0, width - 1, height - 1);

  const scale = Math.max(1, Math.round(Math.min(width, height) / 135));
  raised(ICON_X - 3, ICON_Y - 3, ICON_X + 16 * scale + 2, ICON_Y + ICON.length * scale + 2);
  for (let y = ICON_X - 1; y <= ICON_Y + ICON.length * scale; y += 1) {
    for (let x = ICON_X - 1; x <= ICON_X + 16 * scale; x += 1) {
      set(x, y, FACE);
    }
  }
  ICON.forEach((row, y) => {
    [...row].forEach((cell, x) => {
      const color = ICON_COLORS[cell] ?? FACE;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          set(ICON_X + x * scale + dx, ICON_Y + y * scale + dy, color);
        }
      }
    });
  });

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  // each row: its filter (0, none), then its pixels
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    pixels.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
