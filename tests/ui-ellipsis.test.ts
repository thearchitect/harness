// Text the UI shows marks something cut or still going with three dots, `...`; the one-character
// ellipsis `…` is only for a name cut to fit in a row of the left lane or of the panel (AGENTS.md,
// "Architecture, UI and UX"). Two sides of it: the UI's sources, where a `…` outside a comment is a
// text the UI shows, and the screens' baselines, where a `…` stands only in the lane's and the
// panel's regions. What the platform cuts by itself (the app's `numberOfLines`) is the platform's.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const ELLIPSIS = "…";

/** The UI's sources: the clients' model and drawing, the extension's dialogs and commands, the CLI's output, the browser's group titles. */
const SOURCES = [
  "packages/client/src",
  "packages/tui/src",
  "packages/app/src",
  "packages/extension/src/presentation",
  "packages/extension/src/packages",
  "packages/cli/src",
  "packages/protocol/src/browser-extension.ts",
];

/** Files that cut names to fit in a row of the lane or of the panel, or draw `…` as a glyph, by file: why. */
const NAMES: Record<string, string> = {
  "packages/extension/src/presentation/tui/cut.ts": "`cutName`: a name cut to fit in a row of the lane or of the panel",
  "packages/client/src/workbench/panel-tabs.ts": "the panel's tabs: their names cut to their cells",
  "packages/client/src/workbench/hub-section.ts": "the panel's rows of permissions and devices: their names cut to the row",
  "packages/app/src/ui/tools.tsx": "a running call's glyph of state beside ✓ ✗ ⊘, as pi's codemode draws it in the TUI",
};

/** The web's regions of the lane and of the panel: an accessibility snapshot's line under one of them is theirs. */
const WEB_REGIONS = ['- list "hubs"', '- tablist "sessions"', '- list "session items"', '- menu "harness panel"'];

const SCREENS = join(ROOT, "tests/fixtures/screens");

function sources(path: string): string[] {
  if (path.endsWith(".ts") || path.endsWith(".tsx")) {
    return [path];
  } else {
    return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const inner = join(path, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "node_modules" ? [] : sources(inner);
      } else {
        return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [inner] : [];
      }
    });
  }
}

/** A line's code without its comment: a line that starts as a comment has none, a trailing `// …` goes (never a URL's `://`). */
function code(line: string): string {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("{/*")) {
    return "";
  } else {
    return line.replace(/\s\/\/\s.*$/, "");
  }
}

test("the UI's texts mark a cut or what is still going with three dots", () => {
  const found: string[] = [];
  for (const path of SOURCES.flatMap((source) => sources(join(ROOT, source)))) {
    const name = relative(ROOT, path);
    if (NAMES[name] === undefined) {
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (code(line).includes(ELLIPSIS)) {
            found.push(`${name}:${index + 1}: ${line.trim()}`);
          } else {
            // a comment's, or none
          }
        });
    } else {
      // a name cut in the lane or the panel, with its reason
    }
  }
  assert.deepEqual(found, [], "the UI marks a cut or what is still going with `...`; `…` is only for a name cut in a row of the lane or of the panel (cutName)");
});

/** A TUI screen's `…` outside the lane (left of the column every row divides with `│`) and the panel (right of a row's `┃`). */
function tuiStrays(rows: readonly string[]): string[] {
  const width = Math.max(0, ...rows.map((row) => row.length));
  const divider = Array.from({ length: width }, (_, column) => column).find((column) => rows.every((row) => row[column] === "│"));
  const lane = divider ?? 0;
  return rows.flatMap((row, index) => {
    const panel = row.indexOf("┃");
    const shown = row.slice(lane, panel === -1 ? undefined : panel);
    return shown.includes(ELLIPSIS) ? [`row ${index}: ${row.trimEnd()}`] : [];
  });
}

/** A web screen's `…` outside the lane's and the panel's regions: an accessibility line by its ancestors, a style by its text. */
function webStrays(aria: readonly string[], styles: readonly string[]): string[] {
  const inRegion: string[] = [];
  const strays: string[] = [];
  const ancestors: { indent: number; line: string }[] = [];
  for (const line of aria) {
    const indent = line.length - line.trimStart().length;
    while (ancestors.length > 0 && (ancestors.at(-1)?.indent ?? 0) >= indent) {
      ancestors.pop();
    }
    const regional = ancestors.some((ancestor) => WEB_REGIONS.some((region) => ancestor.line.startsWith(region)));
    if (regional) {
      inRegion.push(line);
    } else if (line.includes(ELLIPSIS)) {
      strays.push(`aria: ${line.trim()}`);
    } else {
      // outside, without one
    }
    ancestors.push({ indent, line: line.trim() });
  }
  for (const style of styles) {
    const text = style.split(" │ ")[0] ?? "";
    if (text.includes(ELLIPSIS) && !inRegion.some((line) => line.includes(text))) {
      strays.push(`style: ${style}`);
    } else {
      // a region's text, or none
    }
  }
  return strays;
}

test("the screens show `…` only in the lane and the panel", () => {
  const found: string[] = [];
  for (const theme of readdirSync(SCREENS)) {
    for (const file of readdirSync(join(SCREENS, theme)).filter((name) => name.endsWith(".json") && name !== "known-issues.json")) {
      const screen = JSON.parse(readFileSync(join(SCREENS, theme, file), "utf8")) as { rows?: string[]; aria?: string[]; styles?: string[] };
      const strays = screen.rows !== undefined ? tuiStrays(screen.rows) : webStrays(screen.aria ?? [], screen.styles ?? []);
      found.push(...strays.map((stray) => `${theme}/${file}: ${stray}`));
    }
  }
  assert.deepEqual(found, [], "a screen shows `…` only for a name cut in a row of the lane or of the panel");
});
