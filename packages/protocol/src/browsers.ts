// The machine's browser as the hub and its browser host speak of it: the host's stream with its hub
// (JSON lines on fd 3: requests with ids and their answers, the host's log records for the hub's log).

import type { BrowserCallArgs } from "./hub.ts";
import type { LogRecord } from "./log.ts";

/**
 * A request of the hub to its browser host, sent as `{ id, request }` (the request's own fields keep
 * their names). `caller_gone`: an agent ended, its session's own browser closes. `adopt`: the hub
 * started, the machine's browser its holder runs (if one does) is taken. `configure`: the ways
 * (below) changed: the machine's browser's proxy is told. Beside it, `proxies`:
 * the hub's gateway as the browsers opened from now on reach it.
 */
export type HostRequest = { op: "open"; url?: string } | { op: "call"; args: BrowserCallArgs } | { op: "caller_gone"; caller: string } | { op: "adopt" } | { op: "configure" };

/**
 * The ways of the browsers the hub gives its host with each request: a session's own goes the
 * agents' way, through the hub's gateway (`session`, its door); the machine's browser through its
 * own proxy (proxy/browser-main.ts), which goes the operator's proxy (`remote`) or, without one,
 * its own way.
 */
export type BrowserProxies = { session: string; remote?: BrowserProxyConfig["remote"] };

/** The control's interface of the machine's browser's proxy (proxy/browser-main.ts) this harness speaks. */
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

/** The machine's browser as it runs now: its own proxy's last word (none: not connected to it). */
export type BrowserRunning = { proxy?: BrowserProxyState };

/** What the host writes: an answer to a request, a record of its log (source `browser`), the machine's browser opened or (null) ended. */
export type HostRecord = { id: number; ok: true; data: unknown } | { id: number; ok: false; error: string } | { log: LogRecord } | { browser: BrowserRunning | null };
