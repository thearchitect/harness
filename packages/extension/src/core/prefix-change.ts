// Why a request's cached prefix was lost: what of it changed since the session's request before it.
// A provider bills a cache miss again when the prefix it cached changed: the system prompt, the
// tools, or the messages it had — rewritten by an extension (magic-context's compaction drops and
// summarizes old messages) or by anything else that changes what is sent. Each request is looked
// at as the provider gets it (pi's before_provider_request), its parts fingerprinted without the
// cache's own marks; what changed is written to the session as a hidden entry (never the model's),
// and a client's cache-miss notice names it (client notices.ts). A new start of the context on
// purpose — a pi compaction, a move in the tree, another model — begins anew: nothing to compare.

import { createHash } from "node:crypto";
import type { PrefixChangeEntry } from "#protocol/entry-types.ts";

/** A request's parts as fingerprints: its model, system prompt, tools, and each message. */
export type Fingerprint = { model: string; system: string; tools: string; messages: string[] };

type Payload = Record<string, unknown>;

/** The cache's own marks: where a prefix is cached is no part of it. */
const CACHE_MARKS = new Set(["cache_control", "cachePoint", "prompt_cache_key"]);

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value, (key, inner: unknown) => (CACHE_MARKS.has(key) ? undefined : inner))).digest("hex");
}

const isSystem = (message: unknown): boolean => {
  const role = (message as { role?: unknown } | null)?.role;
  return role === "system" || role === "developer";
};

/**
 * A provider's request as its parts, whatever its API: Anthropic's `system`/`messages`, OpenAI's
 * chat (`messages` with system ones first) and responses (`instructions`/`input`), Google's
 * `systemInstruction`/`contents`. Undefined: no messages found (a request of another shape).
 */
export function fingerprint(payload: unknown): Fingerprint | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  } else {
    const request = payload as Payload;
    const list = Array.isArray(request.messages) ? request.messages : Array.isArray(request.input) ? request.input : Array.isArray(request.contents) ? request.contents : undefined;
    if (list === undefined) {
      return undefined;
    } else {
      const system = request.system ?? request.instructions ?? request.systemInstruction ?? list.filter(isSystem);
      return {
        model: String(request.model ?? ""),
        system: hash(system),
        tools: hash(request.tools ?? []),
        messages: list.filter((message) => !isSystem(message)).map(hash),
      };
    }
  }
}

/** What changed between two requests of the same model; undefined: nothing of the prefix. */
export function prefixChange(before: Fingerprint, after: Fingerprint): PrefixChangeEntry | undefined {
  const system = before.system !== after.system;
  const tools = before.tools !== after.tools;
  const from = before.messages.findIndex((message, index) => after.messages[index] !== message);
  const history = from !== -1 ? { from, of: before.messages.length } : undefined;
  return system || tools || history !== undefined ? { system, tools, ...(history !== undefined ? { history } : {}) } : undefined;
}

/** The session's requests, one after another: each against the one before. */
export class PrefixWatch {
  private last: Fingerprint | undefined;

  /** A request: what of its prefix changed since the last one (none for the first, or after a new start). */
  request(payload: unknown): PrefixChangeEntry | undefined {
    const current = fingerprint(payload);
    const before = this.last;
    if (current === undefined) {
      return undefined; // not a request of messages: the next one is compared with the last that was
    } else {
      this.last = current;
      return before !== undefined && before.model === current.model ? prefixChange(before, current) : undefined;
    }
  }

  /** The context starts anew on purpose (a compaction, a move in the tree, a new session): nothing to compare with. */
  reset(): void {
    this.last = undefined;
  }
}
