/**
 * harness - what the browser host's browsers share (host.ts): the browser to run and how a model's
 * script and its result are handled. The browsers themselves: shared.ts (the machine's, the
 * operator's with the models), session.ts (a session's own profile); how they are run:
 * profile-policy.ts, chrome.ts, attach.ts.
 */

import { errors, type BrowserContext, type Locator, type Page } from "patchright";
import { SECRET_MASK } from "../tools/secrets.ts";
import { execFile } from "node:child_process";
import type { BrowserProxyConfig, SentItem } from "#protocol/browsers.ts";
import type { ExtensionMessage, ExtensionState } from "#protocol/browser-extension.ts";

/** Patchright's default action and navigation timeout, in ms. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** How long `show` lets a page settle before outlining it, in ms. */
const SETTLE_TIMEOUT_MS = 5_000;
/** The longest page outline `show` returns, in characters. */
const OUTLINE_LIMIT = 8_000;
export const BLANK = "about:blank";

/**
 * How long a call of a model may take: below what its MCP client waits (120 s), so the model is told
 * why. A script that does not end by then is left to its page; the browser takes the next call.
 */
export const CALL_LIMIT_MS = 100_000;

/** `work` within the call's limit; one that does not end is told so (it goes on, unawaited). */
export async function withinCallLimit<T>(work: Promise<T>, limitMs = CALL_LIMIT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the script did not end within ${Math.round(limitMs / 1000)} s; it goes on in its page, and the browser takes the next call. A wait for what never comes (a selector, a condition, an event) wants a timeout of its own.`)),
      limitMs,
    );
  });
  // its own end, after the limit, is nobody's
  work.catch(() => undefined);
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------------------------------------------------------
 * Pure parts
 * ------------------------------------------------------------------------- */

/** The browser executable: the user's HARNESS_BROWSER, else the bundle's. */
export function browserExecutable(env: NodeJS.ProcessEnv): { path: string } | { problem: string } {
  const own = env.HARNESS_BROWSER;
  const bundled = env.HARNESS_BUNDLED_BROWSER;
  if (own) {
    return { path: own };
  } else if (bundled) {
    return { path: bundled };
  } else {
    return { problem: "no browser: set HARNESS_BROWSER to a Chrome/Chromium executable" };
  }
}

/** The major version in `<browser> --version` ("Chromium 157.0.8103.50", "Google Chrome 157.0.8103.51"). */
export function majorVersion(versionOutput: string): { major: string } | { problem: string } {
  const match = /(\d+)\.\d+\.\d+\.\d+/.exec(versionOutput);
  if (match) {
    return { major: match[1] };
  } else {
    return { problem: `cannot read the browser version from "${versionOutput.trim()}"` };
  }
}

/**
 * The user agent the regular browser of this platform sends: headless
 * Chromium announces itself as HeadlessChrome, which sites treat as a bot.
 */
export function regularUserAgent(major: string, platform: NodeJS.Platform, arch: string): string {
  let system: string;
  switch (platform) {
    case "linux":
      system = `X11; Linux ${arch === "arm64" ? "aarch64" : "x86_64"}`;
      break;
    case "darwin":
      // Chrome reports this frozen value on every Mac.
      system = "Macintosh; Intel Mac OS X 10_15_7";
      break;
    default:
      throw new Error(`unsupported platform: ${platform}`);
  }
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** The graphical session a window opens in: what the browser's environment needs of it. */
export type Screen = { env: Record<string, string> };

/** The variables of a graphical session a browser's window needs (X11 or Wayland, the session's bus for its keyring). */
const SESSION_VARIABLES = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "XDG_CURRENT_DESKTOP"] as const;

/** `systemctl --user show-environment` as the user's service manager answers it; undefined when none answers. */
export type UserManager = (env: Record<string, string>) => Promise<string | undefined>;

const systemdUserManager: UserManager = (env) =>
  new Promise((resolve) => {
    execFile("systemctl", ["--user", "show-environment"], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 5_000 }, (error, stdout) => resolve(error === null ? stdout : undefined));
  });

/**
 * Where a window can be shown now, asked at each launch (a session begins and ends while the hub runs):
 * macOS: always; Linux: the process's own session, else the graphical session of its user as their
 * service manager has it (a hub run as a system service or over ssh is outside it: the session
 * imports its display and bus there) — undefined when there is none (a server), and the browser runs
 * headless.
 */
export async function screenNow(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, uid: number, manager: UserManager = systemdUserManager): Promise<Screen | undefined> {
  if (platform === "darwin") {
    return { env: {} };
  } else if (platform !== "linux") {
    return undefined;
  } else if (env.DISPLAY || env.WAYLAND_DISPLAY) {
    return { env: {} }; // inside the session: the environment is its own
  } else {
    const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
    const answer = await manager({ XDG_RUNTIME_DIR: runtimeDir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtimeDir}/bus` });
    const session = Object.fromEntries(
      (answer ?? "")
        .split("\n")
        .map((line) => /^([A-Z_]+)=(.*)$/.exec(line))
        .filter((match): match is RegExpExecArray => match !== null && (SESSION_VARIABLES as readonly string[]).includes(match[1] ?? ""))
        .map((match) => [match[1] ?? "", match[2] ?? ""]),
    );
    return session.DISPLAY || session.WAYLAND_DISPLAY ? { env: session } : undefined;
  }
}

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/**
 * A script's return value as MCP content: a string as text, the bytes of a
 * PNG or JPEG (page.screenshot()) as an image, anything else as JSON.
 */
export function toContent(value: unknown): Content {
  if (typeof value === "string") {
    return { type: "text", text: value };
  } else if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    if (bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
      return { type: "image", data: bytes.toString("base64"), mimeType: "image/png" };
    } else if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
      return { type: "image", data: bytes.toString("base64"), mimeType: "image/jpeg" };
    } else {
      throw new Error(`the script returned ${bytes.length} bytes that are not a PNG or JPEG image`);
    }
  } else if (value === undefined) {
    return { type: "text", text: "(the script returned nothing)" };
  } else {
    const json = JSON.stringify(value, null, 2);
    if (json === undefined) {
      throw new Error(`the script returned a ${typeof value}, which has no JSON form`);
    } else {
      return { type: "text", text: json };
    }
  }
}

/** The note a `run` result starts with when the browser had to be reopened. */
export function reopenedNote(url: string): string {
  return `The browser had been closed; reopened headless at ${url}. In-page state was reset - inspect the page before acting on it.`;
}

export const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...params: string[]
) => (page: Page, context: BrowserContext, secrets: ReturnType<ScriptSecrets["scope"]>) => Promise<unknown>;

/** A model's script on a page: its result as content. */
export async function runScript(page: Page, context: BrowserContext, script: string, secrets: ScriptSecrets): Promise<Content> {
  const fn = new AsyncFunction("page", "context", "secrets", script);
  return toContent(await fn(page, context, secrets.scope(page)));
}

/**
 * The session's secrets a script works with (`secrets` in its scope): `fill(target, name)` types a
 * value in a field, `take(target, name)` keeps a field's value (its text when it has none) under a
 * name and returns `$NAME` — a selector or a locator either. Values the script names that the call
 * did not bring are refused; every value is masked in what the call returns.
 */
export class ScriptSecrets {
  private readonly values: Record<string, string>;
  /** What the script took, by name. */
  readonly taken: Record<string, string> = {};

  constructor(values: Record<string, string>) {
    this.values = values;
  }

  scope(page: Page): { fill: (target: string | Locator, name: string) => Promise<void>; take: (target: string | Locator, name: string) => Promise<string> } {
    const locate = (target: string | Locator): Locator => (typeof target === "string" ? page.locator(target) : target);
    return {
      fill: async (target, name) => {
        const value = this.values[name];
        if (value === undefined) {
          throw new Error(`$${name} was not named in the call's secrets: name every secret the script uses`);
        } else {
          await locate(target).fill(value);
        }
      },
      take: async (target, name) => {
        if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
          throw new Error(`${name} is not a variable name: use A-Z, 0-9 and _, not starting with a digit`);
        } else {
          const locator = locate(target);
          const value = await locator.inputValue().catch(async () => (await locator.textContent()) ?? "");
          this.taken[name] = value;
          return `$${name}`;
        }
      },
    };
  }

  /** Content with every value given or taken masked. */
  mask(content: Content[]): Content[] {
    const secrets = [...Object.values(this.values), ...Object.values(this.taken)].filter((value) => value !== "").sort((a, b) => b.length - a.length);
    return content.map((part) => (part.type === "text" ? { ...part, text: secrets.reduce((text, secret) => text.replaceAll(secret, SECRET_MASK), part.text) } : part));
  }
}

/** The regular browser's user agent for this executable (its version read once). */
export function userAgentOf(executable: string): Promise<string> {
  return new Promise((done, fail) => {
    execFile(executable, ["--version"], { timeout: 10_000 }, (error, stdout) => {
      if (error) {
        fail(new Error(`${executable} --version: ${error.message}`));
      } else {
        const version = majorVersion(stdout);
        if ("major" in version) {
          done(regularUserAgent(version.major, process.platform, process.arch));
        } else {
          fail(new Error(version.problem));
        }
      }
    });
  });
}

/** A page as the model is told it (show): its address, title and outline, whether it was still loading or its outline was cut. */
export type PageView = { url: string; title: string; still_loading?: true; outline_cut?: true; outline: string };

/** The page as the operator sees it: URL, title and outline, after it settled. */
export async function describe(page: Page): Promise<PageView> {
  let loading: boolean;
  try {
    await page.waitForLoadState("networkidle", { timeout: SETTLE_TIMEOUT_MS });
    loading = false;
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      loading = true;
    } else {
      throw error;
    }
  }
  const outline = await page.locator("body").ariaSnapshot();
  const cut = outline.length > OUTLINE_LIMIT;
  return { url: page.url(), title: await page.title(), ...(loading ? { still_loading: true } : {}), ...(cut ? { outline_cut: true } : {}), outline: cut ? outline.slice(0, OUTLINE_LIMIT) : outline };
}

/** The DevTools target of a page (a session of its own, detached at once). */
export async function targetOf(context: BrowserContext, page: Page): Promise<string | undefined> {
  const session = await context.newCDPSession(page);
  try {
    const { targetInfo } = await session.send("Target.getTargetInfo");
    return targetInfo.targetId;
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** How a browser is run here: what, through what, where its relays listen, with or without a window. */
export type Runtime = {
  executable: string;
  /** The user's harness home: the machine's browser's run directory and log (holder.ts). */
  home: string;
  /** The holder of the machine's browser (nix/browser-holder.c); undefined: none here. */
  holder: string | undefined;
  /** macOS: the holder a session's own browser is spawned through (`--spawn`); undefined: Chrome runs directly. */
  spawner: string | undefined;
  env: NodeJS.ProcessEnv;
  /** The user's run directory: the relays' sockets. */
  runDir: string;
  /** Where a window can be shown now; undefined: the browsers run headless (screenNow). */
  screen: () => Promise<Screen | undefined>;
  /** Whether Chrome can have its sandbox here (host.ts SANDBOX_ENV). */
  sandbox: boolean;
  /** The hub's gateway as a session's own browser opened now reaches it (the agents' way); undefined: its own way out. */
  sessionProxy: () => string | undefined;
  /** The machine's browser's own proxy's way now (proxy-link.ts). */
  browserProxy: () => BrowserProxyConfig;
  /** The machine's browser's way as the hub decides it now, for its extension (extension-link.ts). */
  browserWay: () => Omit<ExtensionState, "ports">;
  /** harness's extension of the machine's browser, built (undefined: none here). */
  extension: string | undefined;
  /** A message of the extension for the hub. */
  extensionMessage: (message: ExtensionMessage) => void;
  /** What the operator sent from the browser to a session, for the hub. */
  sent: (items: SentItem[]) => void;
  log: (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;
};
