// The machine's browser as the hub and its browser host speak of it: the host's stream with its hub
// (JSON lines on fd 3: requests with ids and their answers, the host's log records for the hub's log).

import type { ExtensionMessage, ExtensionState, ExtensionStatus } from "./browser-extension.ts";
import type { BrowserCallArgs } from "./hub.ts";
import type { LogRecord } from "./log.ts";

/**
 * A request of the hub to its browser host, sent as `{ id, request }` (the request's own fields keep
 * their names; `title`: the name of the caller's session, its tabs' group's). `caller_gone`: an agent ended, its session's own browser closes. `adopt`: the hub
 * started, the machine's browser its holder runs (if one does) is taken. `configure`: the ways
 * (below) changed: the machine's browser's proxy and extension are told. `notice`: words for the
 * operator in the extension's window (nothing was sent: no window). Beside it, `proxies`:
 * the hub's gateway as the browsers opened from now on reach it.
 */
export type HostRequest =
  | { op: "open"; url?: string }
  | { op: "call"; args: BrowserCallArgs; title?: string }
  | { op: "caller_gone"; caller: string }
  | { op: "adopt" }
  | { op: "configure" }
  | { op: "notice"; text: string };

/** What the operator sent from the browser, as the host read it (a file's bytes with it: the hub keeps them). */
export type SentItem =
  | { kind: "text"; text: string }
  | { kind: "url"; url: string }
  | { kind: "file"; name: string; mime: string; base64: string; cut?: boolean }
  /** A secret: its value kept by the hub like a file's, never in an event or a log. */
  | { kind: "secret"; name: string; value: string };

/**
 * The ways of the browsers the hub gives its host with each request: a session's own goes the
 * agents' way, through the hub's gateway (`session`, its door). The machine's browser goes as its
 * extension sets it (`way`, the ports aside: protocol/browser-extension.ts): through its own proxy
 * (hub/browser-proxy-main.ts), which goes the operator's proxy whenever it is on (`remote`), or its own
 * way.
 */
export type BrowserProxies = { session: string; remote?: BrowserProxyConfig["remote"]; way: Omit<ExtensionState, "ports"> };

/** The control's interface of the machine's browser's proxy (hub/browser-proxy-main.ts) this harness speaks. */
export const BROWSER_PROXY_VERSION = 1;
/** The machine's browser's proxy's way: the operator's proxy, its credentials in its address (none: off). */
export type BrowserProxyConfig = { remote?: { url: string; direct: readonly string[] } };
export type BrowserProxyState = { configured: boolean; failure?: { code: string; at: number } };
export type BrowserProxyMessage = { hello: { version: number } } | { state: BrowserProxyState };
export type BrowserProxyCommand = { config: BrowserProxyConfig } | { exit: true };

/**
 * A file in the machine's browser's profile: its data came from another browser (`harness browser
 * import`, hub/browser-import.ts); the host lays the profile policy over it at the next launch, then
 * removes it (profile-policy.ts seed).
 */
export const IMPORTED_MARKER = ".harness-imported";

/**
 * The machine's browser as it runs now: its own proxy's last word (none: not connected to it), its
 * extension's (none: its link not made yet).
 */
export type BrowserRunning = { proxy?: BrowserProxyState; extension?: ExtensionStatus };

/**
 * What the host writes: an answer to a request, a record of its log (source `browser`), the machine's
 * browser opened or (null) ended, a message of its extension for the hub (the operator's choice in
 * its window: `set`), what the operator sent from the browser to a session (`sent`).
 */
export type HostRecord =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string }
  | { log: LogRecord }
  | { browser: BrowserRunning | null }
  | { extension: ExtensionMessage }
  | { sent: SentItem[] };

/**
 * The `browser` MCP server's tools' texts (the instruction set's `mcp_tools.browser`, as JSON in
 * base64: an MCP server's environment values are templates, `$NAME` in them taken for a variable):
 * the environment it is started with carries them, from the set of the session it works for.
 */
export const BROWSER_TEXTS_ENV = "HARNESS_BROWSER_TEXTS";
