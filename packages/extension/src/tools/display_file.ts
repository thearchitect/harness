/**
 * display_file: shows a file to the operator in the transcript — a text file or
 * an image as it is, any other file as a card (its name, size, type, its path
 * on the hub, its size and time when shown); each with the actions of the
 * operator's client (open, save, ...: they take the file from the hub then).
 * The model gets what was shown (its fields in YAML), never the content; the shown
 * snapshot lives in the result's details, so every client, a resumed session
 * and an HTML export show what the operator saw (presentation/display_file.ts
 * draws it). A binary file's bytes never enter the transcript.
 */

import {
  convertToPng,
  detectSupportedImageMimeTypeFromFile,
  getLanguageFromPath,
  resizeImage,
  truncateHead,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { formatSize, mimeOf } from "#protocol/file-types.ts";
import type { ShownFile } from "#protocol/documents/entries.ts";
import { Type } from "typebox";

/** The largest file display_file shows (a client fetches it from the hub in pieces when the operator takes it). */
export const DISPLAY_FILE_MAX_BYTES = 40 * 1024 * 1024;
/** One display of a text file: at most this many lines and bytes. */
export const DISPLAY_MAX_LINES = 2000;
export const DISPLAY_MAX_BYTES = 256 * 1024;
/** Images are scaled down to fit these before they are stored with the result. */
export const DISPLAY_IMAGE_MAX_PX = 1600;
export const DISPLAY_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

const MARKDOWN_EXTENSIONS = [".md", ".markdown"];

import { displayFileRenderers, type DisplayDetails } from "../presentation/display_file.ts";
import { DETAIL_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { registerOwnTool } from "../core/tool-texts.ts";
import { toYaml } from "../core/yaml.ts";

export type { DisplayDetails };

/** What the model is told of a display: what was shown, never its content. */
export type DisplayAnswer =
  | { path: string; shown: "text"; file_line_count: number; first_line?: number; last_line?: number; next_first_line?: number }
  | { path: string; shown: "image"; width_pixels: number; height_pixels: number }
  | { path: string; shown: "card"; size_bytes: number; note: string };

/** A prepared display: the snapshot and what the model is told. */
export type Display = { details: DisplayDetails; answer: DisplayAnswer };

const DISPLAY_ANSWER_SCHEMA = Type.Union([
  Type.Object({
    path: Type.String(),
    shown: Type.Literal("text"),
    file_line_count: Type.Integer({ minimum: 0 }),
    first_line: Type.Optional(Type.Integer({ minimum: 1 })),
    last_line: Type.Optional(Type.Integer({ minimum: 1 })),
    next_first_line: Type.Optional(Type.Integer({ minimum: 1 })),
  }),
  Type.Object({ path: Type.String(), shown: Type.Literal("image"), width_pixels: Type.Integer({ minimum: 1 }), height_pixels: Type.Integer({ minimum: 1 }) }),
  Type.Object({ path: Type.String(), shown: Type.Literal("card"), size_bytes: Type.Integer({ minimum: 0 }), note: Type.String() }),
]);

function lineNumber(name: string, value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  } else if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a whole number from 1`);
  } else {
    return value;
  }
}

/** Reads the file and prepares what the operator sees, or says why it cannot be shown. */
export async function prepareDisplay(cwd: string, path: string, firstLine?: number, lastLine?: number): Promise<Display> {
  const absolute = resolve(cwd, path);
  const info = await stat(absolute).catch(() => undefined);
  if (info === undefined) {
    throw new Error(`${path} does not exist`);
  } else if (info.isDirectory()) {
    throw new Error(`${path} is a directory: zip it first (zip -r /tmp/${basename(absolute) || "files"}.zip ${path}), then show the zip`);
  } else if (!info.isFile()) {
    throw new Error(`${path} is not a regular file`);
  } else if (info.size > DISPLAY_FILE_MAX_BYTES) {
    throw new Error(`${path} is ${(info.size / 1048576).toFixed(1)} MB: display_file shows at most ${DISPLAY_FILE_MAX_BYTES / 1048576} MB; split it or leave it on the machine and say where`);
  } else {
    const file = await shownFile(absolute);
    const mimeType = await detectSupportedImageMimeTypeFromFile(absolute);
    if (mimeType !== null) {
      if (firstLine !== undefined || lastLine !== undefined) {
        throw new Error("first_line and last_line apply to text files, not to images");
      } else {
        return prepareImage(absolute, path, mimeType, file);
      }
    } else {
      const text = decodeText(await readFile(absolute));
      const first = lineNumber("first_line", firstLine) ?? 1;
      const last = lineNumber("last_line", lastLine);
      if (text !== undefined && last !== undefined && last < first) {
        throw new Error(`last_line ${last} is before first_line ${first}`);
      } else if (text !== undefined) {
        return sliceText(text, path, file, getLanguageFromPath(absolute), MARKDOWN_EXTENSIONS.includes(extname(absolute).toLowerCase()), first, last !== undefined ? last - first + 1 : undefined);
      } else if (firstLine !== undefined || lastLine !== undefined) {
        throw new Error("first_line and last_line apply to text files, not to other files");
      } else {
        return prepareCard(path, file);
      }
    }
  }
}

/** The file as its hub has it now: what the operator's actions take (its real path, its size and time to tell a later change). */
async function shownFile(absolute: string): Promise<ShownFile> {
  const real = await realpath(absolute);
  const info = await stat(real);
  const name = basename(real);
  return { path: real, name, size: info.size, modified: Math.floor(info.mtimeMs), type: mimeOf(name) };
}

/** Any other file: a card, its bytes left on the hub. */
function prepareCard(path: string, file: ShownFile): Display {
  return {
    details: { kind: "file", path, file },
    answer: { path, shown: "card", size_bytes: file.size, note: "shown with open and save actions: nothing reaches the operator's devices until they take it" },
  };
}

async function prepareImage(absolute: string, path: string, mimeType: string, file: ShownFile): Promise<Display> {
  const resized = await resizeImage(await readFile(absolute), mimeType, {
    maxWidth: DISPLAY_IMAGE_MAX_PX,
    maxHeight: DISPLAY_IMAGE_MAX_PX,
    maxBytes: DISPLAY_IMAGE_MAX_BYTES,
  });
  if (resized === null) {
    throw new Error(`${path} could not be decoded as ${mimeType}`);
  } else {
    // Kitty terminals take PNG only.
    const png = resized.mimeType === "image/png" ? resized : await convertToPng(resized.data, resized.mimeType);
    if (png === null) {
      throw new Error(`${path} could not be converted to PNG for the terminal`);
    } else {
      return {
        details: {
          kind: "image",
          path,
          data: png.data,
          mimeType: png.mimeType,
          width: resized.width,
          height: resized.height,
          originalWidth: resized.originalWidth,
          originalHeight: resized.originalHeight,
          file,
        },
        answer: { path, shown: "image", width_pixels: resized.originalWidth, height_pixels: resized.originalHeight },
      };
    }
  }
}

/** The file as UTF-8 text, or undefined when it is binary. */
function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) {
    return undefined;
  } else {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return undefined; // not UTF-8
    }
  }
}

function sliceText(text: string, path: string, file: ShownFile, language: string | undefined, markdown: boolean, first: number, limit: number | undefined): Display {
  const lines = text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  if (lines.length === 0) {
    return {
      details: { kind: "text", path, text: "", language, markdown, firstLine: 0, lastLine: 0, totalLines: 0, file },
      answer: { path, shown: "text", file_line_count: 0 },
    };
  } else if (first > lines.length) {
    throw new Error(`first_line ${first} is beyond the end of ${path} (${lines.length} lines)`);
  } else {
    const slice = lines.slice(first - 1, limit === undefined ? undefined : first - 1 + limit);
    const shown = truncateHead(slice.join("\n"), { maxLines: DISPLAY_MAX_LINES, maxBytes: DISPLAY_MAX_BYTES });
    if (shown.firstLineExceedsLimit) {
      throw new Error(`line ${first} of ${path} is longer than ${DISPLAY_MAX_BYTES / 1024} KB`);
    } else {
      const last = first + shown.outputLines - 1;
      return {
        details: { kind: "text", path, text: shown.content, language, markdown, firstLine: first, lastLine: last, totalLines: lines.length, file },
        // cut by the display limit: the next call's first line shows more
        answer: { path, shown: "text", file_line_count: lines.length, first_line: first, last_line: last, ...(shown.truncated ? { next_first_line: last + 1 } : {}) },
      };
    }
  }
}

export function registerDisplayFile(pi: ExtensionAPI): void {
  registerOwnTool(pi, {
    name: "display_file",
    label: "Display file",
    parameters: Type.Object({
      path: Type.String(),
      first_line: Type.Optional(Type.Integer({ minimum: 1 })),
      last_line: Type.Optional(Type.Integer({ minimum: 1 })),
    }),
    outputSchema: DISPLAY_ANSWER_SCHEMA,
    executionMode: "parallel",
    annotations: { readOnlyHint: true, openWorldHint: false },
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const display = await prepareDisplay(ctx.cwd, params.path, params.first_line, params.last_line);
      return { content: [{ type: "text", text: toYaml(display.answer) }], details: writeEntry(DETAIL_TYPES.displayFile, display.details), structuredContent: display.answer as never };
    },
    renderCall: displayFileRenderers.renderCall,
    renderResult: displayFileRenderers.renderResult,
  }, { DISPLAY_LIMIT_MB: DISPLAY_FILE_MAX_BYTES / 1048576, MAX_LINES: DISPLAY_MAX_LINES, MAX_KB: DISPLAY_MAX_BYTES / 1024 });
}
