/**
 * harness - bundled dependencies.
 *
 * harness is distributed only as a Nix bundle (flake.nix, nix/package.nix): its `harness` entry
 * points $HARNESS_MANIFEST at a JSON file with the absolute store paths and versions of every
 * pinned tool. This module describes the bundle and registers nothing:
 *
 * - readManifest: the manifest, or why it is unusable;
 * - bundledMcpServers: the bundled MCP servers and their exposure policy (an mcp.json entry with
 *   the same name takes precedence, as for any extension-registered server);
 * - lspToolchain: the language servers tools/lsp drives;
 * - depsReport: the dependencies report (the panel's row).
 */

import type { McpServerConfig } from "@earendil-works/pi-coding-agent";
import type { Toolchain } from "./tools/lsp/index.ts";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { entry } from "#protocol/app-root.ts";
import { BROWSER_TEXTS_ENV } from "#protocol/browsers.ts";
import { THROUGH_GATE_ENV } from "#protocol/provider-gate.ts";
import { HARNESS_SECRETS, harnessSecretRef, SECRETS_ROOT_ENV, storedSecretFile } from "#protocol/secrets.ts";
import { TELEGRAM_SERVER, telegramDevice } from "#protocol/telegram.ts";
import { activeInstructions } from "./core/instruction-sets.ts";
import { hubMachine } from "./core/machine.ts";

/**
 * An MCP server's configuration in harness: pi's, and `lend: false` — never lent to another hub's
 * sessions (its machine decides; in a user's mcp.json entry too, where pi keeps the field unread).
 */
export type HarnessMcpServerConfig = McpServerConfig & { lend?: false };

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
  | "telegram-python";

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
};

/** The operator's packages for harness, as the prompt and the report name them: `libreoffice 26.8`. */
export function agentPackagesOf(bundle: { manifest: Manifest } | { problem: string }): string[] {
  if (!("manifest" in bundle)) {
    return []; // outside the bundle: none
  } else {
    return (bundle.manifest.agentPackages ?? []).map((pkg) => (pkg.version !== "" ? `${pkg.name} ${pkg.version}` : pkg.name));
  }
}

/**
 * The harness skills a bundled tool brings: `documents` when the documents tools are installed
 * (not left out by `bundled.documents = "none"`); none outside the bundle.
 */
export function bundledSkills(bundle: { manifest: Manifest } | { problem: string }): string[] {
  if (!("manifest" in bundle)) {
    return []; // outside the bundle: its tools are not there
  } else {
    // the browser server is the bundle's: its skill with it
    const documents = bundle.manifest.bundled?.documents?.mode;
    switch (documents) {
      case "hidden":
      case "path":
        return ["browser", "documents"];
      case "none":
      case undefined:
        return ["browser"];
      default:
        throw new Error(`unknown mode of the documents tools: ${String(documents satisfies never)}`);
    }
  }
}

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

/* ----------------------------------------------------------------------------
 * Language servers
 * ------------------------------------------------------------------------- */

/**
 * The language servers of code intelligence (tools/lsp): the native TypeScript 7 server and its
 * API package, gopls and rust-analyzer. The projects' toolchains (go, cargo) come from PATH.
 */
export function lspToolchain(manifest: Manifest): { toolchain: Toolchain } | { problem: string } {
  const typescriptPackage = manifest.packages?.typescript;
  const missing = [
    ...(["tsgo", "gopls", "rust-analyzer"] as const).filter((id) => manifest.bin[id] === undefined),
    ...(typescriptPackage === undefined ? ["typescript package"] : []),
  ];
  if (missing.length > 0 || typescriptPackage === undefined) {
    return { problem: `the harness manifest lacks ${missing.join(", ")}` };
  } else {
    return {
      toolchain: {
        tsgo: manifest.bin.tsgo,
        typescriptPackage,
        gopls: manifest.bin.gopls,
        rustAnalyzer: manifest.bin["rust-analyzer"],
      },
    };
  }
}

/* ----------------------------------------------------------------------------
 * MCP servers
 * ------------------------------------------------------------------------- */

/**
 * Exposure policy. A declared tool costs every request, and a change to the declared set
 * mid-session misses the prompt cache; and a script reads several pages at once and gives the
 * model what it needs of them. So no tool of the bundle's servers is declared: codemode. Tools we
 * cannot use are hidden, so scripts never find them. The servers that attach to the user's own browser are registered disabled by the
 * extension (enabled in /mcp where the agent runs on the user's machine).
 *
 * Lending: a window lends its machine's servers to the other hubs it reaches, every one but those
 * with `lend: false` — lightpanda (every machine has its own), the servers on the user's own
 * browser (the machine's `browser` is the one lent) and Telegram (each machine its own session,
 * behind its machine's rules).
 */
export function bundledMcpServers(manifest: Pick<Manifest, "bin" | "bundled" | "versions">, here: Here): Record<string, HarnessMcpServerConfig> {
  return { lightpanda: lightpandaServer(manifest.bin), browser: browserServer(manifest.bin), ...userBrowserServers(manifest.bin), ...desktopServer(manifest), ...telegramServer(manifest, here) };
}

/**
 * What the bundled servers depend on beyond the bundle: the hub's machine, whether the store of
 * secrets holds its Telegram session, and the `harness` its servers' secrets are read through.
 */
export type Here = { machine: string; telegramSession: boolean; harness: string };

/**
 * Here as a process the hub started knows it: HARNESS_MACHINE, the store's root (HARNESS_SECRETS_ROOT;
 * none: no session), and the launcher's own command (HARNESS_EXECUTABLE: harness is on no PATH of its
 * own), else `harness`.
 */
export function hereOf(env: NodeJS.ProcessEnv = process.env): Here {
  const machine = hubMachine(env);
  const root = env[SECRETS_ROOT_ENV];
  const executable = env.HARNESS_EXECUTABLE;
  return {
    machine,
    telegramSession: root !== undefined && root !== "" && existsSync(join(root, storedSecretFile("harness", `${HARNESS_SECRETS.telegram.name}.${machine}.env`))),
    harness: executable !== undefined && executable !== "" ? executable : "harness",
  };
}

/**
 * The operator's own Telegram (telegram-mcp), once the store holds this machine's session: run by
 * `harness secret run --no-mask` with its secrets' variables, as a user's server could be (its output
 * the MCP stream, as it is); its tools behind his skill (core/skill-tools.ts: the extension registers
 * it, closed, never as the other bundled servers). Not pi's `!command` in its `env`: pi runs those
 * synchronously in the agent's process at every connection, and seconds of an agent's stopped event
 * loop make a run's start miss its deadlines (magic-context refuses the turn and aborts the run).
 */
function telegramServer(manifest: Pick<Manifest, "bin" | "versions">, here: Here): Record<string, HarnessMcpServerConfig> {
  const command = manifest.bin["telegram-mcp"];
  if (!here.telegramSession || command === undefined) {
    return {}; // no session of this machine (`harness telegram login`), or a bundle from before it
  } else {
    return {
      [TELEGRAM_SERVER]: {
        lend: false,
        description: activeInstructions().mcpServer(TELEGRAM_SERVER),
        command: here.harness,
        // TELEGRAM_API_ID and TELEGRAM_API_HASH, TELEGRAM_SESSION_STRING
        args: ["secret", "run", "--no-mask", harnessSecretRef(HARNESS_SECRETS.telegramApp), harnessSecretRef(HARNESS_SECRETS.telegram, here.machine), "-", command],
        env: {
          // every session runs a server of its own: they share this machine's Telegram session, safely
          TELEGRAM_SESSION_LOCK: "shared",
          ...telegramDevice(here.machine, manifest.versions["telegram-mcp"] ?? ""),
        },
        timeout: 120,
        exposure: "codemode",
      },
    };
  }
}

/** The desktop of this machine through agent-desktop, where the bundle installs it. */
function desktopServer(manifest: Pick<Manifest, "bin" | "bundled">): Record<string, McpServerConfig> {
  const mode = manifest.bundled?.["agent-desktop"]?.mode;
  switch (mode) {
    case "hidden":
    case "path": {
      const command = manifest.bin["agent-desktop"];
      if (command === undefined) {
        throw new Error("harness: the manifest installs agent-desktop without its executable");
      } else {
        return {
          desktop: {
            description: activeInstructions().mcpServer("desktop"),
            command,
            args: ["mcp"],
            timeout: 120,
            exposure: "codemode",
          },
        };
      }
    }
    case "none":
    case undefined:
      return {}; // left out (a server's bundle), or a bundle from before it
    default:
      throw new Error(`unknown mode of agent-desktop: ${String(mode satisfies never)}`);
  }
}

function lightpandaServer(bin: Manifest["bin"]): HarnessMcpServerConfig {
  return {
    lend: false,
    description: activeInstructions().mcpServer("lightpanda"),
    command: bin.lightpanda,
    args: ["mcp"],
    // its pages go the agents' way (core/provider-gate.ts, mcp-launch.ts)
    env: { LIGHTPANDA_DISABLE_TELEMETRY: "true", [THROUGH_GATE_ENV]: "1" },
    timeout: 60,
    exposure: "codemode",
    toolExposure: {
      // record-and-replay scripts: not part of our workflow
      save: "hidden",
      run: "hidden",
      // need TypeSafe (TYPESAFE_API_KEY), not provided
      acceptCookies: "hidden",
      login: "hidden",
      classify: "hidden",
      // HTTP transport only; lightpanda runs over stdio here
      session_new: "hidden",
      session_list: "hidden",
      session_close: "hidden",
    },
  };
}

/**
 * The machine's browser (cli/browser-mcp.ts, a client of its hub's browser host): the one the
 * operator works in, and a session's own profiles. HARNESS_HOME and HARNESS_CALLER (the agent's) name
 * the hub and the agent it works for.
 */
function browserServer(bin: Manifest["bin"]): McpServerConfig {
  return {
    description: activeInstructions().mcpServer("browser"),
    command: bin.node,
    args: [entry("browser-mcp")],
    // its tools' texts: the session's instruction set's (a lent one's: the lending machine's current set);
    // base64, as an env value is a template here ($NAME, a leading !) and the texts hold such characters
    env: { HARNESS_HOME: "${HARNESS_HOME}", HARNESS_CALLER: "${HARNESS_CALLER}", [BROWSER_TEXTS_ENV]: Buffer.from(JSON.stringify(activeInstructions().mcpTools("browser"))).toString("base64") },
    timeout: 120,
    exposure: "codemode",
  };
}

/** The servers that attach to the user's own running browser. */
function userBrowserServers(bin: Manifest["bin"]): Record<string, HarnessMcpServerConfig> {
  // HARNESS_BROWSER (executable) and HARNESS_BROWSER_USER_DATA_DIR (profile) are host settings;
  // without them the servers use their defaults (Chrome's standard locations).
  const browser = process.env.HARNESS_BROWSER;
  const userDataDir = process.env.HARNESS_BROWSER_USER_DATA_DIR;
  return {
    playwright: {
      lend: false,
      description: activeInstructions().mcpServer("playwright"),
      command: bin["playwright-mcp"],
      args: ["--extension"],
      env: browser ? { PLAYWRIGHT_MCP_EXECUTABLE_PATH: browser } : {},
      timeout: 180,
      exposure: "codemode",
    },
    "chromium-devtools": {
      lend: false,
      description: activeInstructions().mcpServer("chromium-devtools"),
      command: bin["chrome-devtools-mcp"],
      args: [
        "--autoConnect",
        ...(userDataDir ? ["--userDataDir", userDataDir.replace(/^~(?=\/|$)/, homedir())] : []),
        "--no-usage-statistics",
        "--no-performance-crux",
        "--redact-network-headers",
        "--screenshotFormat=webp",
        "--screenshotQuality=80",
        "--screenshotMaxWidth=1920",
        "--screenshotMaxHeight=1200",
      ],
      env: { CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: "1" },
      timeout: 180,
      exposure: "codemode",
    },
  };
}

/* ----------------------------------------------------------------------------
 * The dependencies report
 * ------------------------------------------------------------------------- */

/** The dependencies report: the bundle, its update (the given lines), bundled versions. */
export function depsReport(manifest: Manifest, update: readonly string[]): string {
  const width = Math.max(...Object.keys(manifest.versions).map((id) => id.length));
  return [
    `harness ${manifest.harness}`,
    ...update,
    "Bundled:",
    ...Object.entries(manifest.versions)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, version]) => `  ${id.padEnd(width)}  ${version}`),
    ...((manifest.agentPackages ?? []).length > 0 ? ["Added by the operator (on harness's PATH):", ...agentPackagesOf({ manifest }).map((pkg) => `  ${pkg}`)] : []),
  ].join("\n");
}
