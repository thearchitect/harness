// The machine's browsers as the hub and its browser host speak of them: the names the operator
// gives (checked the same in the host and in a client's dialog), and the host's stream with its hub
// (JSON lines on fd 3: requests with ids and their answers, the list's changes as events, the host's
// log records for the hub's log).

import type { BrowserCallArgs, BrowserInfo, BrowserList } from "./hub.ts";
import type { LogRecord } from "./log.ts";

export const DEFAULT_BROWSER = "default";

/** The longest name of a browser. */
export const BROWSER_NAME_MAX = 40;

/** Why `name` cannot name a browser among `others` (the other browsers' names); undefined: it can. */
export function browserNameProblem(name: string, others: readonly string[]): string | undefined {
  const trimmed = name.trim();
  if (trimmed === "") {
    return "a browser needs a name";
  } else if (trimmed !== name) {
    return "a name without spaces around it";
  } else if (name.length > BROWSER_NAME_MAX) {
    return `at most ${BROWSER_NAME_MAX} characters`;
  } else if (/[/@]/.test(name)) {
    return "a name without / and @";
  } else if (others.includes(name)) {
    return `${name} is taken`;
  } else {
    return undefined;
  }
}

/**
 * A request of the hub to its browser host, sent as `{ id, request }` (the request's own fields keep
 * their names). `caller_gone`: an agent ended, its session's own browser closes.
 */
export type HostRequest =
  | { op: "list" }
  | { op: "create"; name: string }
  | { op: "rename"; id: string; name: string }
  | { op: "remove"; id: string }
  | { op: "open"; name?: string }
  | { op: "call"; args: BrowserCallArgs }
  | { op: "caller_gone"; caller: string };

/** What the host writes: an answer to a request, the list after a change, a record of its log (source `browser`). */
export type HostRecord =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string }
  | { event: "browsers"; list: BrowserList }
  | { log: LogRecord };

export type { BrowserInfo, BrowserList };
