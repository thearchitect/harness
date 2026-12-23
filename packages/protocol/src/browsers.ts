// The machine's browser as the hub and its browser host speak of it: the host's stream with its hub
// (JSON lines on fd 3: requests with ids and their answers, the host's log records for the hub's log).

import type { BrowserCallArgs } from "./hub.ts";
import type { LogRecord } from "./log.ts";

/**
 * A request of the hub to its browser host, sent as `{ id, request }` (the request's own fields keep
 * their names). `caller_gone`: an agent ended, its session's own browser closes. `adopt`: the hub
 * started, the machine's browser its holder runs (if one does) is taken. Beside it, `proxies`:
 * the hub's gateway as the browsers opened from now on reach it.
 */
export type HostRequest = { op: "open"; url?: string } | { op: "call"; args: BrowserCallArgs } | { op: "caller_gone"; caller: string } | { op: "adopt" };

/**
 * The hub's gateway as a browser reaches it: a session's own always goes the agents' way; the
 * operator's goes the providers' way only when the operator chose it (absent: its own way).
 */
export type BrowserProxies = { session: string; operator?: string };

/**
 * A file in the machine's browser's profile: its data came from another browser (`harness browser
 * import`, hub/browser-import.ts); the host lays the profile policy over it at the next launch, then
 * removes it (profile-policy.ts seed).
 */
export const IMPORTED_MARKER = ".harness-imported";

/** The machine's browser as it runs now: `proxied`, it was opened through the hub's gateway. */
export type BrowserRunning = { proxied: boolean };

/** What the host writes: an answer to a request, a record of its log (source `browser`), the machine's browser opened or (null) ended. */
export type HostRecord = { id: number; ok: true; data: unknown } | { id: number; ok: false; error: string } | { log: LogRecord } | { browser: BrowserRunning | null };
