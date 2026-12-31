// Where harness's files are, the one place that knows: the app's root (the checkout, or the
// bundle's share/harness/src, which holds the same files) and the process entries under it. In the
// sources an entry is its module; in the bundle (nix/package.nix) every entry is built into one
// file of `dist/` (`dist/<name>.js`, esbuild, the modules it shares with other entries in chunks
// beside it), and HARNESS_BUNDLED is defined. Prompts, skills and documents are read from the root
// in both; child processes start from `entry(name)`. No other module locates a file by its own URL
// (tests/module-graph.test.ts).

declare const HARNESS_BUNDLED: boolean | undefined;

/** True in the bundle's built entries; the sources run as they are. */
export const BUNDLED = typeof HARNESS_BUNDLED !== "undefined" && HARNESS_BUNDLED;

/** The process entries: their names, and their modules in the sources. A new entry is one line here. */
export const ENTRIES = {
  /** A session's agent, a child of its hub. */
  agent: "packages/agent/src/main.ts",
  /** `harness`: the window, the hub, the commands. */
  cli: "packages/cli/src/main.ts",
  /** The hub a window holds, on its worker thread. */
  "hub-worker": "packages/hub/src/hub-worker.ts",
  /** A TUI window's store of its hubs' journals, on its worker thread. */
  "tui-store-worker": "packages/tui/src/store-worker.ts",
  /** A TUI window's Mermaid diagrams, on their worker thread. */
  "tui-diagram-worker": "packages/tui/src/diagram-worker.ts",
  /** A TUI window's images transcoded to PNG and their placeholders, on their worker thread. */
  "tui-image-worker": "packages/tui/src/image-worker.ts",
  /** The machine's browsers, a child of the hub. */
  "browser-host": "packages/extension/src/browser/host-main.ts",
  /** The machine's browser's own proxy, beside it under its holder. */
  "browser-proxy": "packages/hub/src/browser-proxy-main.ts",
  /** The `browser` MCP server of a session. */
  "browser-mcp": "packages/cli/src/browser-mcp.ts",
  /** A bundled MCP server the hub runs for another machine. */
  "mcp-launch": "packages/extension/src/mcp-launch.ts",
  /** An MCP server another machine lends, in a session here. */
  "mcp-bridge": "packages/cli/src/mcp-bridge-main.ts",
  /** The tools of a subagent on Claude Code. */
  "claude-bridge": "packages/cli/src/claude-bridge-main.ts",
  /** The shell's completions (Tab). */
  complete: "packages/cli/src/complete-main.ts",
} as const;

export type EntryName = keyof typeof ENTRIES;

function pathOf(url: URL): string {
  return decodeURIComponent(url.pathname).replace(/\/$/, "");
}

/** The app's root: the checkout, or the bundle's share/harness/src. */
export const APP_ROOT = pathOf(BUNDLED ? new URL("..", import.meta.url) : new URL("../../..", import.meta.url));

/** A file of the app, by its path from the root: `appPath("docs")`. */
export function appPath(...segments: string[]): string {
  return [APP_ROOT, ...segments].join("/");
}

/** The file a process of this entry runs. */
export function entry(name: EntryName): string {
  return BUNDLED ? appPath("dist", `${name}.js`) : appPath(ENTRIES[name]);
}
