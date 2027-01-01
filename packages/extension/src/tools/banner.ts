// banner: a banner into a file in place of its @banner marker, or one drawn again or removed by its
// source line (banner/markers.ts), drawn by the bundle's figlet, toilet and boxes (banner/draw.ts).
// The model gets each banner's fields in YAML, never the banner: it would put it in by retyping it. The change
// is reviewed as an edit (core/authorize.ts), the whole of it once; a refusal writes nothing.

import { withFileMutationQueue, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Type } from "typebox";
import { Banners, type BannerKit } from "../banner/draw.ts";
import { BANNER_MAX_COLUMNS, BANNER_MAX_TEXT, changeBanner, placeMarkers, type BannerChange, type Drawer } from "../banner/markers.ts";
import type { Authorize } from "../core/authorize.ts";
import { registerOwnTool } from "../core/tool-texts.ts";
import { toYaml } from "../core/yaml.ts";

export type BannerRequest = { path: string; source_line?: number; action?: "render" | "remove" };

const LINES = { first_line: Type.Integer({ minimum: 1 }), last_line: Type.Integer({ minimum: 1 }) };

const BANNER_ANSWER_SCHEMA = Type.Union([
  Type.Object({
    path: Type.String(),
    drawn: Type.Array(
      Type.Object({ text: Type.String(), drawn_in: Type.String(), box: Type.Optional(Type.String()), row_count: Type.Integer({ minimum: 1 }), column_count: Type.Integer({ minimum: 1 }), ...LINES }),
    ),
  }),
  Type.Object({ path: Type.String(), removed: Type.Object({ text: Type.String(), ...LINES }) }),
]);

/** The change a request makes to a file's text, and its text after it; a refusal is thrown. */
export async function bannerChange(text: string, request: BannerRequest, drawer: Drawer): Promise<BannerChange & { text: string }> {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  let change: BannerChange;
  if (request.source_line === undefined && request.action === undefined) {
    change = await placeMarkers(lines, request.path, drawer);
  } else if (request.source_line !== undefined && request.action !== undefined) {
    change = await changeBanner(lines, request.path, request.source_line, request.action, drawer);
  } else {
    throw new Error("source_line and action go together: { path, source_line, action } for a banner's source line, { path } for the file's markers");
  }
  return { ...change, text: change.lines.join(eol) };
}

export function registerBanner(pi: ExtensionAPI, bundle: { kit: BannerKit } | { problem: string }, authorize: Authorize): void {
  const banners = "kit" in bundle ? new Banners(bundle.kit) : undefined;
  registerOwnTool(
    pi,
    {
      name: "banner",
      label: "Banner",
      parameters: Type.Object({
        path: Type.String(),
        source_line: Type.Optional(Type.Integer({ minimum: 1 })),
        action: Type.Optional(Type.Union([Type.Literal("render"), Type.Literal("remove")])),
      }),
      outputSchema: BANNER_ANSWER_SCHEMA,
      annotations: { readOnlyHint: false, openWorldHint: false },
      async execute(toolCallId, params, _signal, _onUpdate, ctx) {
        if (banners === undefined) {
          throw new Error(`banners cannot be drawn: ${"problem" in bundle ? bundle.problem : "no kit"}`);
        } else {
          const path = resolve(ctx.cwd, params.path);
          return await withFileMutationQueue(path, async () => {
            const change = await bannerChange(await readFile(path, "utf8"), params, banners);
            const decision = await authorize(ctx, { tool: "banner", toolCallId, paths: [path], lines: change.gate });
            switch (decision.kind) {
              case "blocked":
                return { content: [{ type: "text" as const, text: decision.reason }], details: undefined, isError: true, terminate: decision.terminate };
              case "allowed":
                await writeFile(path, change.text);
                return { content: [{ type: "text" as const, text: toYaml(change.answer) }], details: undefined, structuredContent: change.answer as never };
              default:
                throw new Error(`unknown decision: ${String(decision satisfies never)}`);
            }
          });
        }
      },
    },
    { MAX_TEXT: BANNER_MAX_TEXT, MAX_COLUMNS: BANNER_MAX_COLUMNS },
  );
}
