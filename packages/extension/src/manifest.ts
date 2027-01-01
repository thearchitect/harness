// The bundle's manifest: harness is distributed only as a Nix bundle (flake.nix, nix/package.nix),
// whose `harness` entry points $HARNESS_MANIFEST at a JSON file with the absolute store paths and
// versions of every pinned tool and file. Read here alone, by every process that needs one of them
// (the extension's dependencies, the CLI, the diagrams' rasterizing): nothing but node:fs, so a
// worker that reads it loads nothing else.

import { readFileSync } from "node:fs";

type BinId =
  | "lightpanda"
  | "tsgo"
  | "gopls"
  | "rust-analyzer"
  | "shfmt"
  | "tee"
  | "playwright-mcp"
  | "chrome-devtools-mcp"
  | "node"
  | "browser"
  | "cage"
  // Telegram's MCP server, and its environment's Python (Telethon) the login runs with: on no PATH
  | "telegram-mcp"
  | "telegram-python"
  // banners (banner/draw.ts): figlet draws the .flf fonts, toilet the .tlf ones, boxes the frames; on no PATH
  | "figlet"
  | "toilet"
  | "boxes";

export type Manifest = {
  harness: string;
  versions: Record<string, string>;
  bin: Record<BinId, string> & {
    /** The holder of the machine's browser, a checkout's (nix/browser-holder.c; a bundle runs its app's copy: browser/holder.ts). */
    browserHolder?: string;
    /** The extension of the machine's browser, built: a checkout's (a bundle loads its app's copy: browser/extension-link.ts). */
    browserExtension?: string;
    /** Linux: a fontconfig file for the browser where the system has none (browser/host.ts). */
    browserFonts?: string;
    /** The desktop of this machine (agent-desktop): only where it is installed (its `bundled` mode is not `none`). */
    "agent-desktop"?: string;
  };
  /** Package directories: pi, the bundled pi packages, and typescript (the API tools/lsp loads). */
  packages: Record<string, string>;
  /** SKILL.md files generated from bundled tools (cage: `cage skill`). */
  skills: Record<string, string>;
  /** The bundled skills the package turned off (nix/package.nix `skills`). */
  disabledSkills?: string[];
  /** The tools bundled in a mode (nix/package.nix `bundledTools`): the mode, the executables, the agent's PATH entries of an installed one. */
  bundled?: Record<string, { mode: "none" | "hidden" | "path"; bins: string[]; path?: string }>;
  /** The operator's packages for harness (nix/package.nix `agentPackages`): on its PATH, not on the user's. */
  agentPackages?: { name: string; version: string }[];
  agentPath?: string;
  /** Files read at run time (raster.ts): resvg's WebAssembly, the diagrams' fonts (Liberation Sans), a terminal's screen's (DejaVu Sans Mono). */
  files?: { resvgWasm: string; diagramFonts: string[]; terminalFonts: string[] };
  /** Banners (banner/draw.ts): toilet's own fonts (its share/figlet) and boxes' designs; a bundle from before them has none. */
  banner?: { toiletFonts: string; boxesConfig: string };
};

/** The manifest the bundle points at, or the reason it is unusable. */
export function readManifest(env: NodeJS.ProcessEnv = process.env): { manifest: Manifest } | { problem: string } {
  const path = env.HARNESS_MANIFEST;
  if (path === undefined || path === "") {
    return { problem: "the agent was not started from the harness bundle (HARNESS_MANIFEST is unset)" };
  } else {
    try {
      return { manifest: JSON.parse(readFileSync(path, "utf8")) as Manifest };
    } catch (error) {
      return { problem: `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
}
