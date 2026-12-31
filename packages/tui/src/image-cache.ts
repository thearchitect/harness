// The window's images as PNG on disk (~/.harness/client/cache/images, layout.ts `clientImages`): a
// cache, by the SHA-256 of an image's source bytes, on the images' thread (image-worker.ts). An image
// found there is not transcoded again — in this window, another, or after a restart; one that is not
// there, or whose file does not read as a whole PNG, is transcoded (pi's converter: photon, the EXIF
// orientation applied) and written atomically (packages/store). The directory is the cache's alone:
// removed whole, nothing is lost. It stays bounded by its use: a file is marked at each hit, and at
// the thread's start the files unused for USED_DAYS go.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "#store/atomic.ts";
import { bufferReader, imageSize } from "./image-size.ts";

/** A file not used for this long is removed at the thread's start. */
export const USED_DAYS = 30;

/** An image's source bytes to PNG; null when it does not decode. */
export type PngConverter = (bytes: Uint8Array) => Promise<Uint8Array | null>;

/** An image as PNG: from the cache, transcoded, or transcoded again over a file that did not read. */
export type CachedPng = { png: Buffer; width: number; height: number; from: "cache" | "transcoded" | "rebuilt"; cacheProblem?: string };

export type CacheAnswer = CachedPng | { unreadable: string };

const IEND = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

/** A whole PNG's size: its signature and IHDR at the start, its IEND at the end; undefined for anything else. */
function wholePng(bytes: Buffer): { width: number; height: number } | undefined {
  const size = imageSize(bufferReader(bytes), "image/png");
  if (size !== undefined && bytes.length >= 45 && bytes.subarray(bytes.length - IEND.length).equals(IEND)) {
    return size;
  } else {
    return undefined;
  }
}

/** A file's modification time; undefined when it went meanwhile (another window's sweep). */
function modified(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    } else {
      throw error;
    }
  }
}

export class ImageCache {
  private readonly dir: string;
  private readonly convert: PngConverter;

  constructor(dir: string, convert: PngConverter) {
    this.dir = dir;
    this.convert = convert;
  }

  /** The file of an image's source bytes. */
  fileOf(bytes: Uint8Array): string {
    return join(this.dir, `${createHash("sha256").update(bytes).digest("hex")}.png`);
  }

  /** An image's source bytes as PNG. */
  async png(bytes: Uint8Array): Promise<CacheAnswer> {
    const file = this.fileOf(bytes);
    let found: Buffer | undefined;
    try {
      found = readFileSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        found = undefined; // not in the cache yet
      } else {
        throw error;
      }
    }
    const size = found !== undefined ? wholePng(found) : undefined;
    if (found !== undefined && size !== undefined) {
      // used now: kept past the next sweep
      const now = new Date();
      utimesSync(file, now, now);
      return { png: found, ...size, from: "cache" };
    } else {
      const converted = await this.convert(bytes);
      const png = converted !== null ? Buffer.from(converted.buffer, converted.byteOffset, converted.byteLength) : undefined;
      const made = png !== undefined ? wholePng(png) : undefined;
      if (png === undefined || made === undefined) {
        return { unreadable: "the image does not decode" };
      } else {
        const from = found !== undefined ? "rebuilt" : "transcoded";
        try {
          writeAtomic(file, png, 0o600);
          return { png, ...made, from };
        } catch (error) {
          // shown all the same; the cache could not keep it
          return { png, ...made, from, cacheProblem: (error as Error).message };
        }
      }
    }
  }

  /** The files not used for USED_DAYS before `now` removed; how many. */
  sweep(now: number): number {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return 0; // no cache yet
      } else {
        throw error;
      }
    }
    let removed = 0;
    for (const name of names) {
      const file = join(this.dir, name);
      const used = name.endsWith(".png") ? modified(file) : undefined;
      if (used === undefined) {
        // not the cache's (a temporary file of a write in flight is its writer's), or gone meanwhile
      } else if (now - used > USED_DAYS * 24 * 60 * 60 * 1000) {
        rmSync(file, { force: true });
        removed += 1;
      } else {
        // used lately
      }
    }
    return removed;
  }
}
