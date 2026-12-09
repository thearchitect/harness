// Writes the places of other scripts' letters (packages/tui/src/layout-places.generated.ts): for the
// standard layout of each script that is not Latin, the key of the PC-101 layout each letter is on,
// read from xkeyboard-config's symbols and named through xorgproto's keysymdef.h. The TUI guesses a
// letter's place by it where the terminal does not report one (zellij, legacy Alt):
//   node packages/testkit/src/docs/write-layout-places.ts
// The development shell names both sources (HARNESS_XKB_SYMBOLS, HARNESS_KEYSYMDEF).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const LAYOUT_PLACES_FILE = join(import.meta.dirname, "..", "..", "..", "tui", "src", "layout-places.generated.ts");

/** The layouts read, a script's most used first: a letter two of them place differently keeps the first's place. */
export const LAYOUTS = ["ru", "ua", "by", "kz", "bg", "rs", "mk", "mn", "gr", "il", "ara", "ir", "ge", "am", "th"];

/** The character keys of the PC-101 layout by their xkb names. */
const PC101: Record<string, string> = {
  TLDE: "`",
  ...Object.fromEntries([..."1234567890-="].map((char, index) => [`AE${String(index + 1).padStart(2, "0")}`, char])),
  ...Object.fromEntries([..."qwertyuiop[]"].map((char, index) => [`AD${String(index + 1).padStart(2, "0")}`, char])),
  ...Object.fromEntries([..."asdfghjkl;'"].map((char, index) => [`AC${String(index + 1).padStart(2, "0")}`, char])),
  ...Object.fromEntries([..."zxcvbnm,./"].map((char, index) => [`AB${String(index + 1).padStart(2, "0")}`, char])),
  BKSL: "\\",
};

/** keysymdef.h's names to their characters. */
function keysyms(path: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^#define XK_(\w+)\s+0x([0-9a-fA-F]+)\s*(?:\/\*[^U]*U\+([0-9A-Fa-f]+))?/.exec(line);
    if (match === null) {
      continue; // not a keysym
    } else {
      const value = parseInt(match[2] ?? "0", 16);
      const unicode = match[3] !== undefined ? parseInt(match[3], 16) : value >= 0x1000000 ? value - 0x1000000 : value < 0x100 ? value : undefined;
      if (unicode !== undefined) {
        names.set(match[1] ?? "", String.fromCodePoint(unicode));
      } else {
        // a function keysym: no character
      }
    }
  }
  return names;
}

/** The body of a file's variant (its default when none is named), comments out. */
function variantBody(text: string, variant: string | undefined): string | undefined {
  const source = text.replace(/\/\/.*$/gm, "");
  const header = /((?:[a-z_]+\s+)*)xkb_symbols\s+"([^"]+)"\s*\{/g;
  for (let found = header.exec(source); found !== null; found = header.exec(source)) {
    const wanted = variant !== undefined ? found[2] === variant : /\bdefault\b/.test(found[1] ?? "");
    if (wanted) {
      let depth = 1;
      let end = header.lastIndex;
      while (depth > 0 && end < source.length) {
        depth += source[end] === "{" ? 1 : source[end] === "}" ? -1 : 0;
        end += 1;
      }
      return source.slice(header.lastIndex, end - 1);
    } else {
      // another variant
    }
  }
  return undefined;
}

/** A layout's first-level keysym of each key, its includes read first (a key defined later wins). */
function levelOne(dir: string, spec: string, into: Map<string, string> = new Map()): Map<string, string> {
  const [, file = "", variant] = /^([^(]+)(?:\(([^)]+)\))?$/.exec(spec) ?? [];
  const path = join(dir, file);
  const body = existsSync(path) ? variantBody(readFileSync(path, "utf8"), variant) : undefined;
  if (body === undefined) {
    return into; // a file of modifiers' maps, or no such variant: no letters
  } else {
    const statement = /include\s+"([^"]+)"|key\s*<(\w+)>\s*\{([^}]*)\}/g;
    for (let found = statement.exec(body); found !== null; found = statement.exec(body)) {
      if (found[1] !== undefined) {
        for (const included of found[1].split("+")) {
          levelOne(dir, included, into);
        }
      } else {
        const symbols = (found[3] ?? "").replace(/\w+\[Group\d+\]\s*=\s*"[^"]*"\s*,?/g, "").replace(/symbols\[Group\d+\]\s*=/g, "");
        const first = /\[([^\]]*)\]/.exec(symbols)?.[1]?.split(",")[0]?.trim();
        if (first !== undefined && first !== "" && first !== "any" && first !== "NoSymbol") {
          into.set(found[2] ?? "", first);
        } else {
          // the level kept from an include
        }
      }
    }
    return into;
  }
}

/** Each letter outside ASCII of the layouts, with the PC-101 key it is on. */
export function layoutPlaces(symbols: string, keysymdef: string): [string, string][] {
  const names = keysyms(keysymdef);
  const places = new Map<string, string>();
  for (const layout of LAYOUTS) {
    for (const [key, symbol] of levelOne(symbols, layout)) {
      const place = PC101[key];
      const char = /^U([0-9A-Fa-f]{4,6})$/.test(symbol) ? String.fromCodePoint(parseInt(symbol.slice(1), 16)) : names.get(symbol);
      if (place !== undefined && char !== undefined && char.codePointAt(0)! > 0x7f && !places.has(char.toLowerCase())) {
        places.set(char.toLowerCase(), place);
      } else {
        // not a character key, an ASCII character, or placed by an earlier layout
      }
    }
  }
  return [...places];
}

/** A string literal of ASCII alone: shipped sources are English text, another script's letters escaped. */
function asciiLiteral(text: string): string {
  return `"${[...text].map((char) => ((char.codePointAt(0) ?? 0) > 0x7e ? `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}` : JSON.stringify(char).slice(1, -1))).join("")}"`;
}

export function layoutPlacesSource(symbols: string, keysymdef: string): string {
  const entries = layoutPlaces(symbols, keysymdef).map(([char, place]) => `  [${asciiLiteral(char)}, ${asciiLiteral(place)}], // ${`U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`}`);
  return [
    "// Generated by packages/testkit/src/docs/write-layout-places.ts from xkeyboard-config: do not edit.",
    `// The PC-101 key each letter of another script is on, in the standard layouts (${LAYOUTS.join(", ")}).`,
    "",
    "export const LAYOUT_PLACES: ReadonlyMap<string, string> = new Map([",
    ...entries,
    "]);",
    "",
  ].join("\n");
}

/** The sources the development shell names. */
export function layoutSources(): { symbols: string; keysymdef: string } {
  const symbols = process.env.HARNESS_XKB_SYMBOLS;
  const keysymdef = process.env.HARNESS_KEYSYMDEF;
  if (symbols === undefined || keysymdef === undefined) {
    throw new Error("HARNESS_XKB_SYMBOLS and HARNESS_KEYSYMDEF name xkeyboard-config's symbols and keysymdef.h: the development shell sets them");
  } else {
    return { symbols, keysymdef };
  }
}

if (import.meta.main) {
  const { symbols, keysymdef } = layoutSources();
  writeFileSync(LAYOUT_PLACES_FILE, layoutPlacesSource(symbols, keysymdef));
  process.stdout.write(`${LAYOUT_PLACES_FILE}\n`);
}
